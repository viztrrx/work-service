/* Saints Screen: this Mac's screen, sound, mouse and keyboard, for its owner's console.

   agent/saints-agent.py carries this file, compiles it on the Mac and starts it
   inside the app "Saints Screen", whose permissions it then has. One run is one
   visit. It talks on stdin and stdout:

     [length, 4 bytes][channel, 1 byte][bytes]
       channel 0   what goes through the Worker to the viewer and back
       channel 1   from the agent (JSON): how much may be on its way, and how much a second

   Channel 0 is encrypted here and in the viewer. Neither the agent nor the
   Worker has the keys: they come from a key exchange made for each visit
   (ECDH, P-256), which both ends prove with the Mac's "screen key", a secret
   that is made on the Mac and typed into the viewer's device once.

     viewer   1, version, its public key (65), HMAC(screen key, "viewer" + it)
     Mac      1, version, its public key (65), HMAC(screen key, "mac" + both)
     then     2, counter (8), AES-256-CTR of the message, HMAC-SHA256 of both (16)

   Each direction has its own keys and its own counter, which has to go up by
   one: nothing can be read, changed, left out, repeated or put in by the way.
   Nothing is captured and nothing is pressed before the viewer has proved itself. */
#import <AppKit/AppKit.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CommonCrypto/CommonCryptor.h>
#import <CommonCrypto/CommonDigest.h>
#import <CommonCrypto/CommonHMAC.h>
#import <CoreImage/CoreImage.h>
#import <CoreMedia/CoreMedia.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <Security/Security.h>
#import <VideoToolbox/VideoToolbox.h>
#include <dlfcn.h>
#include <mach/mach_time.h>
#include <unistd.h>
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

enum { VERSION = 1, PART = 512 * 1024, IN_MAX = 2 * 1024 * 1024, IDLE_S = 30 * 60, TILE = 64, HELLO_S = 20, LEFT = 10, BYE = 11, STOPPED = 12, OFF = 13 };

static double now(void) { return CACurrentMediaTime(); }
static double num(id x) { return [x isKindOfClass:[NSNumber class]] ? [x doubleValue] : 0; }
static NSString *str(id x) { return [x isKindOfClass:[NSString class]] ? x : @""; }
static void say(NSString *s) { fprintf(stderr, "[saints-screen] %s\n", s.UTF8String); }
static BOOL lockNow(void) {   // what the Apple menu's Lock Screen does
  void *l = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_LAZY);
  int (*f)(void) = l ? dlsym(l, "SACLockScreenImmediate") : NULL;
  return f && f() == 0;
}

// ---- Is it allowed, is it locked ----
static BOOL maySee(void) { return CGPreflightScreenCaptureAccess(); }
static BOOL mayPress(void) { return AXIsProcessTrusted(); }
static BOOL isLocked(void) {
  NSDictionary *d = CFBridgingRelease(CGSessionCopyCurrentDictionary());
  return [d[@"CGSSessionScreenIsLocked"] boolValue];
}

// ---- Writing, whole and in turn ----
static dispatch_queue_t outQ;
static BOOL broken = NO;            // the agent is gone
static void (^onBroken)(void) = nil;
static void writeAll(const void *p, size_t n) {
  const uint8_t *b = p;
  while (n && !broken) {
    ssize_t w = write(1, b, n);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) { broken = YES; if (onBroken) dispatch_async(dispatch_get_main_queue(), onBroken); return; }
    b += w; n -= (size_t)w;
  }
}
static void put(uint8_t channel, NSData *d) {   // on outQ
  uint8_t h[5]; uint32_t n = CFSwapInt32HostToBig((uint32_t)d.length + 1);
  memcpy(h, &n, 4); h[4] = channel;
  writeAll(h, 5); writeAll(d.bytes, d.length);
}

// ---- The seal ----
static uint8_t outEnc[32], outMac[32], inEnc[32], inMac[32];
static uint64_t outCount = 0, inCount = 0;
static _Atomic uint64_t queued = 0;       // messages sealed or about to be
static NSData *screenKey = nil;
static _Atomic BOOL sealed = NO;
static NSData *hmac(NSData *key, NSArray<NSData *> *parts) {
  CCHmacContext c; uint8_t o[32];
  CCHmacInit(&c, kCCHmacAlgSHA256, key.bytes, key.length);
  for (NSData *p in parts) CCHmacUpdate(&c, p.bytes, p.length);
  CCHmacFinal(&c, o);
  return [NSData dataWithBytes:o length:32];
}
static NSData *word(const char *s) { return [NSData dataWithBytes:s length:strlen(s)]; }
static BOOL same(const uint8_t *a, const uint8_t *b, size_t n) { uint8_t d = 0; for (size_t i = 0; i < n; i++) d |= a[i] ^ b[i]; return d == 0; }
static BOOL ctr(const uint8_t key[32], uint64_t count, const void *in, void *out, size_t n) {
  uint8_t iv[16] = {0}; uint64_t be = CFSwapInt64HostToBig(count); size_t done = 0;
  memcpy(iv, &be, 8);
  CCCryptorRef c = NULL;
  if (CCCryptorCreateWithMode(kCCEncrypt, kCCModeCTR, kCCAlgorithmAES, ccNoPadding, iv, key, 32, NULL, 0, 0, kCCModeOptionCTR_BE, &c) != kCCSuccess) return NO;
  CCCryptorStatus s = CCCryptorUpdate(c, in, n, out, n, &done);
  CCCryptorRelease(c);
  return s == kCCSuccess && done == n;
}
static void tagOf(const uint8_t key[32], const uint8_t *p, size_t n, uint8_t out[32]) { CCHmac(kCCHmacAlgSHA256, key, 32, p, n, out); }
// head and body are one message; it's sealed and written in the order of these calls.
static void sendSealed(NSData *head, NSData *body) {
  queued++;
  dispatch_async(outQ, ^{
    if (!sealed) return;
    size_t n = head.length + body.length;
    NSMutableData *plain = [NSMutableData dataWithCapacity:n];
    [plain appendData:head]; if (body) [plain appendData:body];
    NSMutableData *m = [NSMutableData dataWithLength:1 + 8 + n + 16];
    uint8_t *b = m.mutableBytes, tag[32];
    uint64_t count = ++outCount, be = CFSwapInt64HostToBig(count);
    b[0] = 2; memcpy(b + 1, &be, 8);
    if (!ctr(outEnc, count, plain.bytes, b + 9, n)) _exit(1);
    tagOf(outMac, b + 1, 8 + n, tag); memcpy(b + 9 + n, tag, 16);
    put(0, m);
  });
}
static void tell(NSDictionary *d) {
  if (![NSJSONSerialization isValidJSONObject:d]) { say([NSString stringWithFormat:@"this can't be said: %@", d[@"t"]]); return; }
  NSMutableData *j = [NSMutableData dataWithBytes:"J" length:1];
  [j appendData:[NSJSONSerialization dataWithJSONObject:d options:0 error:nil]];
  sendSealed(j, nil);
}
static NSData *unseal(const uint8_t *b, size_t n) {   // what comes after the 2
  uint64_t be; uint8_t tag[32];
  if (n < 24 || n > IN_MAX) return nil;
  memcpy(&be, b, 8);
  tagOf(inMac, b, n - 16, tag);
  if (!same(tag, b + n - 16, 16) || CFSwapInt64BigToHost(be) != inCount + 1) return nil;
  inCount++;
  NSMutableData *p = [NSMutableData dataWithLength:n - 24];
  return p.length && !ctr(inEnc, inCount, b + 8, p.mutableBytes, p.length) ? nil : p;
}
// The viewer's first message, and the answer to it. NO: it doesn't know the screen key.
static BOOL greet(NSData *m, NSData *key) {
  const uint8_t *b = m.bytes;
  if (m.length != 2 + 65 + 32 || b[0] != 1 || b[1] != VERSION) return NO;
  NSData *theirs = [m subdataWithRange:NSMakeRange(2, 65)], *proof = hmac(key, @[word("saints-screen viewer 1"), theirs]);
  if (!same(proof.bytes, b + 67, 32)) return NO;
  NSDictionary *kind = @{(id)kSecAttrKeyType: (id)kSecAttrKeyTypeECSECPrimeRandom, (id)kSecAttrKeySizeInBits: @256};
  NSMutableDictionary *public = [kind mutableCopy]; public[(id)kSecAttrKeyClass] = (id)kSecAttrKeyClassPublic;
  SecKeyRef mine = SecKeyCreateRandomKey((__bridge CFDictionaryRef)kind, NULL), my = mine ? SecKeyCopyPublicKey(mine) : NULL;
  SecKeyRef their = SecKeyCreateWithData((__bridge CFDataRef)theirs, (__bridge CFDictionaryRef)public, NULL);   // (checks that it's a point on the curve)
  NSData *ours = my ? CFBridgingRelease(SecKeyCopyExternalRepresentation(my, NULL)) : nil;
  NSData *shared = mine && their ? CFBridgingRelease(SecKeyCopyKeyExchangeResult(mine, kSecKeyAlgorithmECDHKeyExchangeStandard, their, (__bridge CFDictionaryRef)@{}, NULL)) : nil;
  if (mine) CFRelease(mine);
  if (my) CFRelease(my);
  if (their) CFRelease(their);
  if (shared.length != 32 || ours.length != 65) return NO;
  // HKDF-SHA256: 128 bytes, a key to encrypt and one to check with for each direction
  NSData *prk = hmac(hmac(key, @[word("saints-screen mix 1"), theirs, ours]), @[shared]), *t = [NSData data];
  NSMutableData *all = [NSMutableData data];
  for (uint8_t i = 1; i <= 4; i++) { t = hmac(prk, @[t, word("saints-screen keys 1"), theirs, ours, [NSData dataWithBytes:&i length:1]]); [all appendData:t]; }
  const uint8_t *k = all.bytes;
  memcpy(outEnc, k, 32); memcpy(outMac, k + 32, 32); memcpy(inEnc, k + 64, 32); memcpy(inMac, k + 96, 32);
  uint8_t h[2] = {1, VERSION};
  NSMutableData *r = [NSMutableData dataWithBytes:h length:2];
  [r appendData:ours]; [r appendData:hmac(key, @[word("saints-screen mac 1"), theirs, ours])];
  dispatch_async(outQ, ^{ put(0, r); });
  sealed = YES;
  return YES;
}

// ---- The screen ----
// A piece of the picture, TILE pixels wide and high. What the viewer has of it: the newest as it is (neither),
// an older one (dirty), or the newest as the video gives it, which is a little soft (soft).
typedef struct { BOOL dirty, soft, fresh; float heat; double when, sent; } Tile;   // heat: changes in about the last second
@interface Screen : NSObject <SCStreamDelegate, SCStreamOutput>
@end
@implementation Screen {
  dispatch_queue_t vq, aq;
  // the visit (main queue)
  NSArray<SCDisplay *> *displays;
  CGDirectDisplayID display;
  CGRect bounds;
  SCStream *stream;
  int wantW, wantH, starting, dark;
  BOOL opened, jpeg, sound, opus, locked, wasLocked, unlockedHere, leaving;
  double lastInput, lastKey, lastMove, ticked;
  NSStatusItem *item;
  NSPanel *banner;
  IOPMAssertionID awake, touched;
  // the picture (vq)
  VTCompressionSessionRef enc;
  CVPixelBufferRef latest;
  BOOL dirty, wantKey, lowLatency, hardware, hidden, exact, photos, tired;
  int width, height, inEncoder, fps, polish, cols, rows;
  Tile *tile;                          // cols x rows of them
  NSMutableArray<NSNumber *> *flights; // when what's in the encoder went in
  uint64_t upTo, frames, dropped;
  double rate, lastEncode, lastExact, firstTime, changedAt, encodeMs, captureMs, compareMs, full, laterAt;
  size_t lastSize;
  CIContext *ci;
  dispatch_source_t later;
  // the sound (aq)
  AudioConverterRef conv;
  NSMutableData *fifo, *packets;
  int packetCount; double quietSince;
  // mouse and keys (main queue)
  CGEventSourceRef src;
  CGPoint at;
  int buttons;
  CGEventFlags mods;
  NSMutableSet<NSNumber *> *held;
  // the pointer and the clipboard (main queue)
  CGPoint toldAt; BOOL toldOn; NSString *toldShape; NSMutableSet<NSString *> *shapes;
  NSInteger clip; double clipUntil;
}

- (instancetype)init {
  self = [super init];
  vq = dispatch_queue_create("video", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
  aq = dispatch_queue_create("audio", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
  src = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
  if (src) CGEventSourceSetLocalEventsSuppressionInterval(src, 0);
  held = [NSMutableSet set]; shapes = [NSMutableSet set]; fifo = [NSMutableData data]; packets = [NSMutableData data]; flights = [NSMutableArray array];
  rate = 6e6; fps = 60; wantW = 1920; wantH = 1200; upTo = 4;
  lastInput = now();
  return self;
}

// -- what the viewer asks --
- (void)ask:(NSDictionary *)m {
  NSString *what = str(m[@"do"]);
  if (![what isEqual:@"ping"] && ![what isEqual:@"open"] && ![what isEqual:@"want"] && ![what isEqual:@"key"] && ![what isEqual:@"share"]) lastInput = now();
  if ([what isEqual:@"ping"]) { tell(@{@"t": @"pong", @"n": @(num(m[@"n"])), @"fps": @(fps), @"rate": @((long)rate), @"enc": @(round(encodeMs * 10) / 10), @"cmp": @(round(compareMs * 10) / 10)}); return; }
  if ([what isEqual:@"open"]) { [self open:m]; return; }
  if ([what isEqual:@"bye"]) { [self end:BYE]; return; }
  if (!opened) return;
  if ([what isEqual:@"share"]) { tell(@{@"t": @"share", @"k": [screenKey base64EncodedStringWithOptions:0]}); return; }   // (for the owner's other devices; who asks has proved that they know it)
  if (m[@"hidden"]) { BOOL h = num(m[@"hidden"]) != 0; dispatch_async(vq, ^{ self->hidden = h; [self pump]; }); return; }   // (nobody sees the page: no pictures)
  if ([what isEqual:@"want"]) { [self want:m]; [self start]; return; }
  if ([what isEqual:@"key"]) { dispatch_async(vq, ^{ self->wantKey = YES; [self pump]; }); return; }
  if ([what isEqual:@"clip"]) { clipUntil = now() + 3; if (num(m[@"now"])) { clip = -1; } return; }
  if (!mayPress()) { tell(@{@"t": @"say", @"need": @"control", @"text": @"macOS doesn’t let Saints Screen use the mouse and the keyboard yet."}); return; }
  if ([what isEqual:@"move"]) [self moveTo:m];
  else if ([what isEqual:@"down"] || [what isEqual:@"up"]) [self button:m down:[what isEqual:@"down"]];
  else if ([what isEqual:@"wheel"]) [self wheel:m];
  else if ([what isEqual:@"k"]) [self key:m];
  else if ([what isEqual:@"m"]) [self modsTo:(int)num(m[@"m"])];
  else if ([what isEqual:@"text"]) [self type:str(m[@"s"])];
  else if ([what isEqual:@"paste"]) [self paste:str(m[@"s"]) press:num(m[@"press"]) != 0];
  else if ([what isEqual:@"media"]) [self media:(int)num(m[@"k"])];
  else if ([what isEqual:@"lock"]) [self lock];
  else if ([what isEqual:@"unlock"]) [self unlock:str(m[@"s"])];
  else if ([what isEqual:@"free"]) [self letGo];
}
- (void)want:(NSDictionary *)m {
  if (m[@"w"]) { wantW = MAX(320, MIN(3840, (int)num(m[@"w"]))); wantH = MAX(240, MIN(2400, (int)num(m[@"h"]))); }
  if (m[@"display"]) display = (CGDirectDisplayID)num(m[@"display"]);
  if (m[@"codec"]) jpeg = ![str(m[@"codec"]) isEqual:@"h264"];
  if (m[@"sound"]) { sound = num(m[@"sound"]) != 0; opus = [str(m[@"audio"]) isEqual:@"opus"]; }
  if (m[@"codec"]) { double x = num(m[@"exact"]); dispatch_async(vq, ^{ self->exact = x > 0; self->photos = x > 1; }); }   // (older viewers can't put pieces together; 2: photos exactly, too)
  if (m[@"fps"]) { int f = MAX(5, MIN(120, (int)num(m[@"fps"]))); dispatch_async(vq, ^{ self->fps = f; }); }
}
- (void)open:(NSDictionary *)m {
  if (opened) return;
  opened = YES;
  [self want:m];
  locked = wasLocked = isLocked();
  // A screen that's off comes on, and stays on for the visit.
  IOPMAssertionDeclareUserActivity(CFSTR("Saints Screen"), kIOPMUserActiveLocal, &touched);
  IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep, kIOPMAssertionLevelOn, CFSTR("Saints Screen: someone is looking"), &awake);
  [self notice];
  [NSTimer scheduledTimerWithTimeInterval:1.0 / 30 repeats:YES block:^(NSTimer *t) { [self pointer]; }];
  [NSTimer scheduledTimerWithTimeInterval:0.5 repeats:YES block:^(NSTimer *t) { [self look]; }];
  clip = NSPasteboard.generalPasteboard.changeCount;
  [self start];
}
- (void)look {
  BOOL l = isLocked();
  if (l != locked) {
    locked = l;
    if (!l && wasLocked && now() - lastKey < 20) unlockedHere = YES;
    if (l) { wasLocked = YES; unlockedHere = NO; [self letGo]; }
    tell(@{@"t": @"locked", @"on": @(l)});
    [self start];   // (the capture may have ended with the other screen)
  }
  NSPasteboard *p = NSPasteboard.generalPasteboard;
  if (now() < clipUntil && p.changeCount != clip) {
    clip = p.changeCount; clipUntil = 0;
    NSString *s = [p stringForType:NSPasteboardTypeString];
    tell(s ? @{@"t": @"clip", @"s": s.length > 200000 ? [s substringToIndex:200000] : s} : @{@"t": @"clip", @"none": @YES});
  }
  if (now() - ticked > 10) { ticked = now(); tell(@{@"t": @"tick"}); }   // (a browser slows down a page nobody sees, but not its answers)
  if (now() - lastInput > IDLE_S) { tell(@{@"t": @"end", @"why": @"idle"}); [self end:BYE]; }
}
- (void)end:(int)code {
  if (leaving) return;
  leaving = YES;
  [self letGo];
  if (stream) [stream stopCaptureWithCompletionHandler:^(NSError *e) {}];
  if (code == LEFT || code == BYE) code = unlockedHere && !isLocked() ? code : 0;   // (the agent's side locks it again)
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ _exit(code); });   // (nobody reads what is left)
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 150 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ dispatch_sync(outQ, ^{}); _exit(code); });
}
- (void)gone { [self end:LEFT]; }
- (BOOL)isOpen { return opened; }
- (void)relock { unlockedHere = YES; }   // the visit before this one unlocked it

// -- the notice on the Mac --
- (void)notice {
  item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
  item.button.attributedTitle = [[NSAttributedString alloc] initWithString:@"● Screen shared" attributes:@{NSForegroundColorAttributeName: NSColor.systemRedColor, NSFontAttributeName: [NSFont menuBarFontOfSize:0]}];
  NSMenu *menu = [NSMenu new];
  [menu addItemWithTitle:@"Your Saints Service console sees and controls this Mac" action:nil keyEquivalent:@""];
  [menu addItem:NSMenuItem.separatorItem];
  [[menu addItemWithTitle:@"Stop" action:@selector(stopNow:) keyEquivalent:@""] setTarget:self];
  [[menu addItemWithTitle:@"Stop, and keep it off" action:@selector(stopNow:) keyEquivalent:@""] setTag:1];
  menu.itemArray.lastObject.target = self;
  item.menu = menu;
  NSTextField *t = [NSTextField labelWithString:@"●  This Mac’s screen is open in your Saints Service console. Stop it in the menu bar."];
  t.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium]; t.textColor = NSColor.whiteColor;
  NSSize s = t.fittingSize; NSRect f = NSMakeRect(0, 0, s.width + 36, s.height + 18), on = NSScreen.mainScreen.visibleFrame;
  f.origin = NSMakePoint(NSMidX(on) - f.size.width / 2, NSMaxY(on) - f.size.height - 10);
  banner = [[NSPanel alloc] initWithContentRect:f styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:NO];
  banner.level = NSStatusWindowLevel; banner.ignoresMouseEvents = YES; banner.opaque = NO; banner.backgroundColor = NSColor.clearColor; banner.hasShadow = YES;
  banner.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorStationary;
  NSView *v = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, f.size.width, f.size.height)];
  v.wantsLayer = YES; v.layer.backgroundColor = [NSColor colorWithRed:0.72 green:0.11 blue:0.11 alpha:0.96].CGColor; v.layer.cornerRadius = f.size.height / 2;
  t.frame = NSMakeRect(18, 9, s.width, s.height); [v addSubview:t];
  banner.contentView = v; [banner orderFrontRegardless];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 7 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ [self->banner orderOut:nil]; self->banner = nil; });
}
- (void)stopNow:(NSMenuItem *)which {
  tell(@{@"t": @"end", @"why": which.tag == 1 ? @"off" : @"stopped"});
  [self end:which.tag == 1 ? OFF : STOPPED];
}

// -- capturing --
- (void)start {
  if (leaving) return;
  int turn = ++starting;
  if (!maySee()) { tell(@{@"t": @"say", @"need": @"screen", @"text": @"macOS doesn’t let Saints Screen see the screen yet."}); return; }
  [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES completionHandler:^(SCShareableContent *c, NSError *e) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (turn != self->starting || self->leaving) return;
      if (!c.displays.count) {   // it's off (Esc on the lock screen does that): on again
        IOPMAssertionDeclareUserActivity(CFSTR("Saints Screen"), kIOPMUserActiveLocal, &self->touched);
        [self trouble:e why:++self->dark > 4 ? @"This Mac has no display that’s on. Is its lid closed?" : @"Waking the Mac’s display…" turn:turn]; return;
      }
      self->dark = 0;
      self->displays = [c.displays sortedArrayUsingComparator:^NSComparisonResult(SCDisplay *a, SCDisplay *b) {
        return CGDisplayIsMain(a.displayID) ? NSOrderedAscending : CGDisplayIsMain(b.displayID) ? NSOrderedDescending : [@(a.frame.origin.x) compare:@(b.frame.origin.x)]; }];
      [self begin:turn];
    });
  }];
}
- (void)trouble:(NSError *)e why:(NSString *)why turn:(int)turn {
  say([NSString stringWithFormat:@"no picture: %@ (%@ %ld)", why, e.domain, (long)e.code]);
  tell(@{@"t": @"say", @"text": why, @"code": e ? [NSString stringWithFormat:@"%@ %ld", e.domain, (long)e.code] : @"", @"locked": @(isLocked())});
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1500 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ if (turn == self->starting) [self start]; });
}
- (void)begin:(int)turn {
  SCDisplay *d = nil;
  for (SCDisplay *x in displays) if (x.displayID == display) d = x;
  if (!d) d = displays.firstObject;
  display = d.displayID; bounds = CGDisplayBounds(display);
  CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
  double pw = mode ? CGDisplayModeGetPixelWidth(mode) : d.width, ph = mode ? CGDisplayModeGetPixelHeight(mode) : d.height, hz = mode ? CGDisplayModeGetRefreshRate(mode) : 0;
  if (mode) CGDisplayModeRelease(mode);
  for (NSScreen *s in NSScreen.screens) if ([s.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == display) hz = MAX(hz, s.maximumFramesPerSecond);
  if (pw < 1 || ph < 1) { pw = d.width; ph = d.height; }
  double k = MIN(1, MIN(wantW / pw, wantH / ph));
  if (!jpeg) k = MIN(k, MIN(4096 / pw, 2304 / ph));   // (the most H.264 has)
  if (tired) k = MIN(k, MIN(2560 / pw, 1600 / ph));
  int w = ((int)lround(pw * k)) & ~1, h = ((int)lround(ph * k)) & ~1;
  SCStreamConfiguration *c = [SCStreamConfiguration new];
  c.width = w; c.height = h; c.scalesToFit = YES; c.showsCursor = NO; c.queueDepth = 6;
  c.pixelFormat = kCVPixelFormatType_32BGRA; c.colorSpaceName = kCGColorSpaceSRGB;   // (every pixel's own colour; the encoder makes of it what it needs)
  if (@available(macOS 14.0, *)) c.captureResolution = SCCaptureResolutionBest;
  int f = fps;
  c.minimumFrameInterval = f >= 120 ? kCMTimeZero : CMTimeMake(1000, (int32_t)(f * 1100));   // (a little less than the gap, so none is missed)
  if (@available(macOS 13.0, *)) { c.capturesAudio = sound; c.sampleRate = 48000; c.channelCount = 2; c.excludesCurrentProcessAudio = YES; }
  SCContentFilter *all = [[SCContentFilter alloc] initWithDisplay:d excludingWindows:@[]];
  NSMutableArray *list = [NSMutableArray array];
  for (SCDisplay *x in displays) {
    NSString *name = @"";
    for (NSScreen *s in NSScreen.screens) if ([s.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == x.displayID) name = s.localizedName;
    [list addObject:@{@"id": @(x.displayID), @"name": name, @"w": @(x.width), @"h": @(x.height), @"main": @(CGDisplayIsMain(x.displayID) != 0)}];
  }
  tell(@{@"t": @"ready", @"displays": list, @"display": @(display), @"w": @(w), @"h": @(h), @"pw": @(pw), @"ph": @(ph), @"points": @[@(bounds.size.width), @(bounds.size.height)], @"hz": @(hz),
         @"locked": @(locked), @"control": @(mayPress()), @"codec": jpeg ? @"jpeg" : @"h264"});
  toldOn = NO; toldAt = CGPointMake(-9, -9);
  BOOL pics = jpeg;
  dispatch_async(vq, ^{ [self size:w by:h pictures:pics]; });
  SCStream *old = stream; stream = nil;
  void (^go)(void) = ^{
    if (turn != self->starting || self->leaving) return;
    SCStream *s = [[SCStream alloc] initWithFilter:all configuration:c delegate:self]; NSError *bad = nil;
    self->stream = s;
    [s addStreamOutput:self type:SCStreamOutputTypeScreen sampleHandlerQueue:self->vq error:&bad];
    if (@available(macOS 13.0, *)) { if (self->sound) [s addStreamOutput:self type:SCStreamOutputTypeAudio sampleHandlerQueue:self->aq error:&bad]; }
    [s startCaptureWithCompletionHandler:^(NSError *e) {
      if (e) dispatch_async(dispatch_get_main_queue(), ^{ if (turn == self->starting) { self->stream = nil; [self trouble:e why:@"The Mac doesn’t show its screen right now." turn:turn]; } });
    }];
  };
  if (old) [old stopCaptureWithCompletionHandler:^(NSError *e) { dispatch_async(dispatch_get_main_queue(), go); }]; else go();
}
- (void)stream:(SCStream *)s didStopWithError:(NSError *)e {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (s != self->stream || self->leaving) return;
    self->stream = nil;
    [self trouble:e why:@"The Mac stopped showing its screen." turn:++self->starting];
  });
}
- (void)stream:(SCStream *)s didOutputSampleBuffer:(CMSampleBufferRef)b ofType:(SCStreamOutputType)type {
  if (type != SCStreamOutputTypeScreen) { [self hear:b]; return; }
  NSArray *all = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(b, NO);
  NSDictionary *a = all.firstObject;
  if ([a[SCStreamFrameInfoStatus] integerValue] != SCFrameStatusComplete) return;
  CVPixelBufferRef p = CMSampleBufferGetImageBuffer(b);
  if (!p) return;
  double shown = num(a[SCStreamFrameInfoDisplayTime]);
  if (shown) { static mach_timebase_info_data_t tb; if (!tb.denom) mach_timebase_info(&tb); double ms = ((double)mach_absolute_time() - shown) * tb.numer / tb.denom / 1e6; if (ms > 0 && ms < 1000) captureMs = captureMs * 0.9 + ms * 0.1; }
  int changed = [self compare:p];
  CVPixelBufferRetain(p);
  if (latest) CVPixelBufferRelease(latest);
  latest = p;
  if (!changed) return;
  dirty = YES; changedAt = now(); polish = 0;
  [self pump];
}

// Which tiles aren't what they were in the picture before. (macOS has an idea of that too, its "dirty rects", but a piece missed here would stay wrong.)
- (int)compare:(CVPixelBufferRef)p {
  double t = now(); int n = cols * rows, changed = 0;
  Tile *all = tile; int C = cols, W = width, H = height;
  if (!all) return 0;
  if (!latest || CVPixelBufferGetWidth(p) != (size_t)W || CVPixelBufferGetHeight(p) != (size_t)H) { for (int i = 0; i < n; i++) all[i].fresh = YES; }
  else {
    CVPixelBufferRef old = latest;
    CVPixelBufferLockBaseAddress(p, kCVPixelBufferLock_ReadOnly); CVPixelBufferLockBaseAddress(old, kCVPixelBufferLock_ReadOnly);
    const uint8_t *a = CVPixelBufferGetBaseAddress(p), *b = CVPixelBufferGetBaseAddress(old); size_t sa = CVPixelBufferGetBytesPerRow(p), sb = CVPixelBufferGetBytesPerRow(old);
    dispatch_apply((size_t)rows, DISPATCH_APPLY_AUTO, ^(size_t r) {
      for (int y = (int)r * TILE, end = MIN(H, y + TILE); y < end; y++) {
        const uint8_t *u = a + y * sa, *v = b + y * sb;
        if (!memcmp(u, v, W * 4)) continue;
        for (int c = 0; c < C; c++) { Tile *q = &all[r * C + c]; if (!q->fresh && memcmp(u + c * TILE * 4, v + c * TILE * 4, (MIN(W, (c + 1) * TILE) - c * TILE) * 4)) q->fresh = YES; }
      }
    });
    CVPixelBufferUnlockBaseAddress(old, kCVPixelBufferLock_ReadOnly); CVPixelBufferUnlockBaseAddress(p, kCVPixelBufferLock_ReadOnly);
  }
  for (int i = 0; i < n; i++) if (all[i].fresh) { Tile *q = &all[i]; q->fresh = NO; q->dirty = YES; q->heat = q->heat * exp(q->when - t) + 1; q->when = t; changed++; }
  double took = (now() - t) * 1000; compareMs = compareMs ? compareMs * 0.95 + took * 0.05 : took;
  return changed;
}

// -- encoding: only as much as the way to the viewer takes, and always the newest --
- (void)size:(int)w by:(int)h pictures:(BOOL)pics {
  if (enc) { VTCompressionSessionInvalidate(enc); CFRelease(enc); enc = NULL; }
  if (latest) { CVPixelBufferRelease(latest); latest = NULL; }
  width = w; height = h; dirty = NO; wantKey = YES; inEncoder = 0; lastEncode = 0; polish = 0; full = 0;
  cols = (w + TILE - 1) / TILE; rows = (h + TILE - 1) / TILE; free(tile); tile = calloc((size_t)(cols * rows), sizeof(Tile)); [flights removeAllObjects];
  if (pics) return;
  // The video chip's mode for calls and remote screens; where there is none (a virtual Mac), the plain one.
  for (int i = 0; i < 2 && !enc; i++) {
    NSMutableDictionary *s = [@{(id)kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: @YES} mutableCopy];
    if (!i) s[(id)kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = @YES;
    lowLatency = !i;
    OSStatus bad = VTCompressionSessionCreate(NULL, w, h, kCMVideoCodecType_H264, (__bridge CFDictionaryRef)s, NULL, NULL, NULL, NULL, &enc);
    if (bad) { say([NSString stringWithFormat:@"no encoder (%d, low latency %d)", (int)bad, !i]); enc = NULL; }
  }
  if (!enc) { tell(@{@"t": @"say", @"need": @"jpeg", @"text": @"This Mac has no video encoder."}); return; }
  void (^set)(CFStringRef, id) = ^(CFStringRef k, id v) { OSStatus bad = VTSessionSetProperty(self->enc, k, (__bridge CFTypeRef)v); if (bad) say([NSString stringWithFormat:@"%@: %d", (__bridge NSString *)k, (int)bad]); };
  set(kVTCompressionPropertyKey_RealTime, @YES);
  set(kVTCompressionPropertyKey_AllowFrameReordering, @NO);
  set(kVTCompressionPropertyKey_ProfileLevel, (__bridge id)(lowLatency ? kVTProfileLevel_H264_ConstrainedHigh_AutoLevel : kVTProfileLevel_H264_High_AutoLevel));
  set(kVTCompressionPropertyKey_ExpectedFrameRate, @(fps));
  set(kVTCompressionPropertyKey_AverageBitRate, @((long)rate));
  set(kVTCompressionPropertyKey_MaxKeyFrameInterval, @100000);
  set(kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, @3600);
  set(kVTCompressionPropertyKey_ColorPrimaries, (__bridge id)kCVImageBufferColorPrimaries_ITU_R_709_2);
  set(kVTCompressionPropertyKey_TransferFunction, (__bridge id)kCVImageBufferTransferFunction_sRGB);   // (what the pixels are; else a browser makes the video a little lighter than the pieces)
  set(kVTCompressionPropertyKey_YCbCrMatrix, (__bridge id)kCVImageBufferYCbCrMatrix_ITU_R_709_2);
  if (@available(macOS 11.0, *)) if (!lowLatency) set(kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, @YES);
  VTCompressionSessionPrepareToEncodeFrames(enc);
  CFBooleanRef hw = NULL;
  VTSessionCopyProperty(enc, kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, NULL, &hw);
  hardware = hw == kCFBooleanTrue; if (hw) CFRelease(hw);
  say([NSString stringWithFormat:@"%dx%d, up to %d fps, %@ encoder%@", w, h, fps, hardware ? @"the chip’s" : @"a software", lowLatency ? @", low latency" : @""]);
}
- (void)allow:(NSDictionary *)m {   // from the agent, which sees what has arrived
  dispatch_async(vq, ^{
    if (m[@"upto"]) self->upTo = (uint64_t)num(m[@"upto"]);
    double r = num(m[@"rate"]);
    if (r) { self->rate = MAX(2e5, MIN(8e7, r)); if (self->enc) VTSessionSetProperty(self->enc, kVTCompressionPropertyKey_AverageBitRate, (__bridge CFTypeRef)@((long)self->rate)); }
    [self pump];
  });
}
- (void)soon:(double)s {
  double due = now() + s;
  if (later) { if (due >= laterAt - 0.001) return; dispatch_source_cancel(later); later = nil; }   // (the earlier of the two; pump looks again at the rest)
  laterAt = due;
  later = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, DISPATCH_TIMER_STRICT, vq);
  dispatch_source_set_timer(later, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(MAX(s, 0.0005) * NSEC_PER_SEC)), DISPATCH_TIME_FOREVER, 200 * NSEC_PER_USEC);
  dispatch_source_t mine = later;
  dispatch_source_set_event_handler(mine, ^{ if (self->later != mine) return; dispatch_source_cancel(mine); self->later = nil; [self pump]; });
  dispatch_resume(mine);
}
- (uint32_t)ms:(double)t { if (!firstTime) firstTime = t; return (uint32_t)((t - firstTime) * 1000); }
- (void)pump {   // on vq
  if (!latest || hidden || (!jpeg && !enc)) return;
  double t = now();
  BOOL again = NO;
  if (!dirty && !wantKey) {
    // A picture that stays gets sharper. For a viewer that puts pieces together: twice as video, which is quick, and then
    // as it is. For another: the same one again and again, while there's room, until it adds nothing.
    BOOL any = NO; for (int i = 0; exact && i < cols * rows && !any; i++) any = tile[i].soft;
    if (exact && !any) return;
    if (exact && (jpeg || polish >= 2)) { if (queued < upTo && [self rest:t most:16 deep:2]) [self soon:0.0005]; return; }   // (pictures that come in between go first)
    if (polish >= 24 || inEncoder || (jpeg && polish)) return;
    double wait = (jpeg ? 0.35 : polish ? 0.04 : 0.08) - (t - MAX(changedAt, lastEncode));
    if (wait > 0) { [self soon:wait]; return; }
    again = YES;
  }
  int n = 0, all = cols * rows; BOOL hot = NO;
  for (int i = 0; i < all; i++) if (tile[i].dirty) { n++; if (tile[i].heat > 14) hot = YES; }
  if (queued + inEncoder >= upTo) return;
  // A little that changed (a letter, a blinking line) goes as it is. What keeps moving, or is large, is video.
  if (exact && !again && !wantKey && !hot && n <= MAX(8, all / 40)) {
    if (inEncoder) return;   // (that one first: its end comes back here)
    double gap = 1.0 / (fps * 1.1) - (t - lastEncode);
    if (gap > 0) { [self soon:gap]; return; }
    lastEncode = t; dirty = NO; frames++;
    for (int i = 0; i < all; i++) if (tile[i].dirty) { int c = i % cols, r = i / cols, w = 1; while (c + w < cols && w < 16 && tile[i + w].dirty) w++; [self piece:CGRectMake(c, r, w, 1) at:[self ms:t]]; }
    [self soon:0.05];
    return;
  }
  if (inEncoder > 3) {   // the encoder can't keep up: after a while, fewer pixels
    if (!tired && ++full > 150 && width * height > 2560 * 1600) { tired = YES; say(@"fewer pixels: the encoder can't keep up"); dispatch_async(dispatch_get_main_queue(), ^{ [self start]; }); }
    return;
  }
  full = MAX(0, full - 0.5);
  double per = jpeg ? lastSize * 8.0 : width * (double)height * 0.04 * (exact && !wantKey ? MAX(0.1, n / (double)all) : 1), gap = MAX(1.0 / (fps * 1.1), per / rate);
  if (!again && t - lastEncode < gap) { [self soon:gap - (t - lastEncode)]; return; }
  uint32_t ms = [self ms:t];
  BOOL key = wantKey;
  if (again) polish++;
  // Which tiles this is for: those that changed, and when it's the same one again those that are soft.
  NSMutableData *on = [NSMutableData dataWithLength:(size_t)all]; uint8_t *o = on.mutableBytes;
  for (int i = 0; i < all; i++) o[i] = key || (again ? tile[i].soft : tile[i].dirty);
  NSData *where = exact && !key && !jpeg ? [self rects:o] : nil;   // (it may take in a few more)
  CGRect part = [self around:o];
  if (jpeg) for (int i = 0; i < all; i++) if (again || CGRectIntersectsRect(part, CGRectMake(i % cols * TILE, i / cols * TILE, TILE, TILE))) o[i] = 1;   // (one picture of all that's between them, too)
  for (int i = 0; i < all; i++) if (o[i] || (!exact && !jpeg)) { tile[i].dirty = NO; tile[i].soft = YES; tile[i].sent = t; }
  dirty = NO; wantKey = NO; lastEncode = t;
  if (jpeg) { [self picture:ms whole:key || again part:part fine:again]; return; }
  inEncoder++; frames++; [flights addObject:@(t)];
  CMTime pts = CMClockGetTime(CMClockGetHostTimeClock());
  VTCompressionSessionRef mine = enc;
  OSStatus bad = VTCompressionSessionEncodeFrameWithOutputHandler(enc, latest, pts, kCMTimeInvalid, key ? (__bridge CFDictionaryRef)@{(id)kVTEncodeFrameOptionKey_ForceKeyFrame: @YES} : NULL, NULL,
    ^(OSStatus status, VTEncodeInfoFlags flags, CMSampleBufferRef out) {
      size_t size = 0;
      BOOL good = status == noErr && out && !(flags & kVTEncodeInfo_FrameDropped) && (size = [self video:out at:ms rects:where]) > 0;
      double took = (now() - t) * 1000;
      dispatch_async(self->vq, ^{
        if (mine != self->enc) return;
        self->inEncoder = MAX(0, self->inEncoder - 1);
        [self->flights removeObject:@(t)];
        self->encodeMs = self->encodeMs ? self->encodeMs * 0.9 + took * 0.1 : took;
        if (!good) { self->dropped++; [self missed:on]; if (key) self->wantKey = YES; [self soon:0.008]; return; }
        self->lastSize = size;
        if (again && size < 1500) self->polish = 99;
        [self pump];
        if (!self->dirty && (self->exact || self->polish < 24)) [self soon:0.08];
      });
    });
  if (bad) { inEncoder--; [flights removeObject:@(t)]; [self missed:on]; wantKey = YES; say([NSString stringWithFormat:@"encoding: %d", (int)bad]); [self soon:0.05]; return; }
  // Beside something that moves, what came to rest gets sharp as well, a little at a time.
  if (exact && t - lastExact > 0.03 && queued + inEncoder + 2 < upTo && [self rest:t most:8 deep:1]) lastExact = t;
}
- (void)missed:(NSData *)on { const uint8_t *o = on.bytes; if (on.length != (size_t)(cols * rows)) return; for (int i = 0; i < cols * rows; i++) if (o[i]) tile[i].dirty = YES; dirty = YES; }
// The next piece that is soft and has come to rest, as it is. NO: there is none now.
- (BOOL)rest:(double)t most:(int)most deep:(int)deep {
  double oldest = flights.count ? flights.firstObject.doubleValue : 1e99;   // (a video picture on its way with an older look of it would come after the piece)
  BOOL later_ = NO, (^still)(Tile *) = ^BOOL(Tile *q) { return q->soft && !q->dirty && t - q->when > 0.15 && q->sent < oldest; };
  for (int i = 0; i < cols * rows; i++) {
    if (!still(&tile[i])) { later_ |= tile[i].soft; continue; }
    int c = i % cols, r = i / cols, w = 1, h = 1;
    while (c + w < cols && w < most && still(&tile[i + w])) w++;
    while (r + h < rows && h < deep) { int x = 0; while (x < w && still(&tile[i + h * cols + x])) x++; if (x < w) break; h++; }
    [self piece:CGRectMake(c, r, w, h) at:[self ms:t]];
    return YES;
  }
  if (later_) [self soon:0.05];
  return NO;
}
// These tiles (in tiles) the way they are: PNG, and where that is long, as with a photo, a good JPEG (unless it's to be exact there, too).
- (void)piece:(CGRect)q at:(uint32_t)ms {
  @autoreleasepool {
    for (int r = (int)q.origin.y; r < (int)CGRectGetMaxY(q); r++) for (int c = (int)q.origin.x; c < (int)CGRectGetMaxX(q); c++) { Tile *x = &tile[r * cols + c]; x->dirty = x->soft = NO; }
    CGRect f = CGRectIntersection(CGRectMake(q.origin.x * TILE, q.origin.y * TILE, q.size.width * TILE, q.size.height * TILE), CGRectMake(0, 0, width, height));
    int x = (int)f.origin.x, y = (int)f.origin.y, w = (int)f.size.width, h = (int)f.size.height;
    CVPixelBufferLockBaseAddress(latest, kCVPixelBufferLock_ReadOnly);
    size_t row = CVPixelBufferGetBytesPerRow(latest); const uint8_t *from = (const uint8_t *)CVPixelBufferGetBaseAddress(latest) + y * row + x * 4;
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB); CGDataProviderRef d = CGDataProviderCreateWithData(NULL, from, row * (h - 1) + w * 4, NULL);
    CGImageRef i = CGImageCreate(w, h, 8, 32, row, cs, kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little, d, NULL, false, kCGRenderingIntentDefault);
    NSData *(^as)(CFStringRef, NSDictionary *) = ^NSData *(CFStringRef kind, NSDictionary *how) {
      NSMutableData *o = [NSMutableData data]; CGImageDestinationRef to = i ? CGImageDestinationCreateWithData((__bridge CFMutableDataRef)o, kind, 1, NULL) : NULL;
      if (!to) return nil;
      CGImageDestinationAddImage(to, i, (__bridge CFDictionaryRef)how); BOOL good = CGImageDestinationFinalize(to); CFRelease(to); return good ? o : nil; };
    NSData *o = as(CFSTR("public.png"), nil);   // (icons and writing stay below 1.6 bytes a pixel, photos don't)
    if (!photos && o.length > w * (size_t)h * 1.6) { NSData *j = as(CFSTR("public.jpeg"), @{(id)kCGImageDestinationLossyCompressionQuality: @0.93}); if (j && j.length < o.length * 0.6) o = j; }
    if (i) CGImageRelease(i);
    CGDataProviderRelease(d); CGColorSpaceRelease(cs);
    CVPixelBufferUnlockBaseAddress(latest, kCVPixelBufferLock_ReadOnly);
    if (o) [self show:o in:f whole:NO at:ms];
  }
}
// The tiles as rectangles, for the viewer: count, and x, y, width, height of each.
- (NSData *)rects:(uint8_t *)o {
  enum { MOST = 48 }; int list[MOST][4], n = 0;
  for (int r = 0; r < rows && n <= MOST; r++) for (int c = 0; c < cols;) {
    if (!o[r * cols + c]) { c++; continue; }
    int w = 1; while (c + w < cols && o[r * cols + c + w]) w++;
    int k = 0; while (k < n && !(list[k][0] == c && list[k][2] == w && list[k][1] + list[k][3] == r)) k++;   // (goes on from the row above)
    if (k < n) list[k][3]++; else if (n == MOST) { n++; break; } else { list[n][0] = c; list[n][1] = r; list[n][2] = w; list[n++][3] = 1; }
    c += w;
  }
  if (n > MOST) {   // many little places: the one rectangle around them
    int a = cols, b = rows, c = 0, d = 0;
    for (int i = 0; i < cols * rows; i++) if (o[i]) { a = MIN(a, i % cols); c = MAX(c, i % cols + 1); b = MIN(b, i / cols); d = MAX(d, i / cols + 1); }
    for (int r = b; r < d; r++) memset(o + r * cols + a, 1, (size_t)(c - a));
    list[0][0] = a; list[0][1] = b; list[0][2] = c - a; list[0][3] = d - b; n = 1;
  }
  uint8_t count = (uint8_t)n; NSMutableData *d = [NSMutableData dataWithBytes:&count length:1];
  for (int k = 0; k < n; k++) { int x = list[k][0] * TILE, y = list[k][1] * TILE; uint16_t v[4] = {(uint16_t)x, (uint16_t)y, (uint16_t)(MIN(width, x + list[k][2] * TILE) - x), (uint16_t)(MIN(height, y + list[k][3] * TILE) - y)}; for (int i = 0; i < 4; i++) v[i] = CFSwapInt16HostToBig(v[i]); [d appendBytes:v length:8]; }
  return d;
}
- (CGRect)around:(const uint8_t *)o {
  CGRect r = CGRectNull;
  for (int i = 0; i < cols * rows; i++) if (o[i]) r = CGRectUnion(r, CGRectMake(i % cols * TILE, i / cols * TILE, TILE, TILE));
  return CGRectIntersection(r, CGRectMake(0, 0, width, height));
}
- (size_t)video:(CMSampleBufferRef)b at:(uint32_t)ms rects:(NSData *)where {
  CMBlockBufferRef data = CMSampleBufferGetDataBuffer(b);
  CMFormatDescriptionRef f = CMSampleBufferGetFormatDescription(b);
  if (!data || !f) return 0;
  NSArray *all = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(b, NO);
  BOOL key = ![[all.firstObject objectForKey:(id)kCMSampleAttachmentKey_NotSync] boolValue];
  CMVideoDimensions d = CMVideoFormatDescriptionGetDimensions(f);
  static const uint8_t start[4] = {0, 0, 0, 1};
  NSMutableData *o = [NSMutableData data];
  if (key) {
    size_t n = 0;
    CMVideoFormatDescriptionGetH264ParameterSetAtIndex(f, 0, NULL, NULL, &n, NULL);
    for (size_t i = 0; i < n; i++) { const uint8_t *p; size_t len; if (CMVideoFormatDescriptionGetH264ParameterSetAtIndex(f, i, &p, &len, NULL, NULL) == noErr) { [o appendBytes:start length:4]; [o appendBytes:p length:len]; } }
  }
  size_t total = CMBlockBufferGetDataLength(data), from = o.length;
  [o increaseLengthBy:total];
  uint8_t *p = (uint8_t *)o.mutableBytes + from;
  if (CMBlockBufferCopyDataBytes(data, 0, total, p) != noErr) return 0;
  for (size_t i = 0; i + 4 <= total;) { uint32_t n; memcpy(&n, p + i, 4); n = CFSwapInt32BigToHost(n); memcpy(p + i, start, 4); i += 4 + (size_t)n; }
  uint16_t w = CFSwapInt16HostToBig((uint16_t)d.width), h = CFSwapInt16HostToBig((uint16_t)d.height);
  [self parts:o kind:'V' flag:key at:ms more:^(NSMutableData *head) { [head appendBytes:&w length:2]; [head appendBytes:&h length:2]; if (where && !(((uint8_t *)head.bytes)[1] & 4)) { ((uint8_t *)head.mutableBytes)[1] |= 8; [head appendData:where]; } }];
  return o.length;
}
- (void)parts:(NSData *)o kind:(uint8_t)kind flag:(BOOL)flag at:(uint32_t)ms more:(void (^)(NSMutableData *))more {
  uint32_t t = CFSwapInt32HostToBig(ms);
  for (size_t i = 0; i < o.length; i += PART) {
    size_t n = MIN((size_t)PART, o.length - i);
    uint8_t flags = (flag ? 1 : 0) | (i + n < o.length ? 2 : 0) | (i ? 4 : 0);
    NSMutableData *head = [NSMutableData dataWithBytes:&kind length:1];
    [head appendBytes:&flags length:1]; [head appendBytes:&t length:4]; more(head);
    sendSealed(head, [o subdataWithRange:NSMakeRange(i, n)]);
  }
}
- (void)picture:(uint32_t)ms whole:(BOOL)whole part:(CGRect)r fine:(BOOL)fine {
  @autoreleasepool {
    if (!ci) ci = [CIContext contextWithOptions:@{kCIContextCacheIntermediates: @NO}];
    CGRect all = CGRectMake(0, 0, width, height);
    if (whole || CGRectIsEmpty(r)) r = all;
    CIImage *i = [CIImage imageWithCVPixelBuffer:latest];
    CGRect up = CGRectMake(r.origin.x, height - CGRectGetMaxY(r), r.size.width, r.size.height);
    i = [[i imageByCroppingToRect:up] imageByApplyingTransform:CGAffineTransformMakeTranslation(-up.origin.x, -up.origin.y)];
    double q = fine ? 0.82 : rate > 1.2e7 ? 0.7 : rate > 5e6 ? 0.55 : 0.38;
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    NSData *j = [ci JPEGRepresentationOfImage:i colorSpace:cs options:@{(id)kCGImageDestinationLossyCompressionQuality: @(q)}];
    CGColorSpaceRelease(cs);
    frames++; lastSize = j.length;
    if (!j) { wantKey = YES; [self soon:0.05]; return; }
    [self show:j in:r whole:whole at:ms];
    if (!fine) [self soon:exact ? 0.15 : 0.35];
  }
}
- (void)show:(NSData *)j in:(CGRect)r whole:(BOOL)whole at:(uint32_t)ms {
  uint16_t v[6] = {(uint16_t)width, (uint16_t)height, (uint16_t)r.origin.x, (uint16_t)r.origin.y, (uint16_t)r.size.width, (uint16_t)r.size.height};
  for (int n = 0; n < 6; n++) v[n] = CFSwapInt16HostToBig(v[n]);
  NSData *where = [NSData dataWithBytes:v length:12];
  [self parts:j kind:'P' flag:whole at:ms more:^(NSMutableData *head) { [head appendData:where]; }];
}

// -- sound --
static OSStatus feed(AudioConverterRef c, UInt32 *n, AudioBufferList *io, AudioStreamPacketDescription **d, void *me) {
  NSMutableData *f = (__bridge NSMutableData *)me;
  UInt32 have = (UInt32)(f.length / 8);
  if (*n > have) *n = have;
  io->mNumberBuffers = 1; io->mBuffers[0].mNumberChannels = 2; io->mBuffers[0].mDataByteSize = *n * 8; io->mBuffers[0].mData = f.mutableBytes;
  return *n ? noErr : -1;
}
- (void)hear:(CMSampleBufferRef)b {   // on aq
  CMItemCount n = CMSampleBufferGetNumSamples(b);
  const AudioStreamBasicDescription *d = CMAudioFormatDescriptionGetStreamBasicDescription(CMSampleBufferGetFormatDescription(b));
  if (!n || !d || d->mFormatID != kAudioFormatLinearPCM || !(d->mFormatFlags & kAudioFormatFlagIsFloat) || d->mBitsPerChannel != 32) return;
  struct { AudioBufferList l; AudioBuffer more; } bufs; CMBlockBufferRef hold = NULL;
  if (CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(b, NULL, &bufs.l, sizeof bufs, NULL, NULL, kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment, &hold) != noErr) return;
  NSMutableData *mix = [NSMutableData dataWithLength:(size_t)n * 8];
  float *o = mix.mutableBytes, top = 0;
  const float *l = bufs.l.mBuffers[0].mData, *r = bufs.l.mNumberBuffers > 1 ? bufs.l.mBuffers[1].mData : NULL;
  UInt32 ch = bufs.l.mBuffers[0].mNumberChannels;
  for (CMItemCount i = 0; i < n; i++) { float a = r ? l[i] : l[i * ch], z = r ? r[i] : ch > 1 ? l[i * ch + 1] : a; o[2 * i] = a; o[2 * i + 1] = z; top = MAX(top, MAX(fabsf(a), fabsf(z))); }
  if (hold) CFRelease(hold);
  double t = now();
  if (top > 0.00002f) quietSince = 0; else if (!quietSince) quietSince = t;
  if (quietSince && t - quietSince > 0.6) { fifo.length = 0; packets.length = 0; packetCount = 0; return; }   // silence isn't sent
  if (queued > upTo + 40) return;   // (the way is full)
  [fifo appendData:mix];
  while (fifo.length >= 960 * 8) {
    if (opus) {
      if (!conv) {
        AudioStreamBasicDescription in = {48000, kAudioFormatLinearPCM, kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, 8, 1, 8, 2, 32, 0}, out = {48000, kAudioFormatOpus, 0, 0, 960, 0, 2, 0, 0};
        OSStatus bad = AudioConverterNew(&in, &out, &conv); UInt32 bits = 96000;
        if (bad) { say([NSString stringWithFormat:@"no Opus: %d", (int)bad]); conv = NULL; opus = NO; continue; }
        AudioConverterSetProperty(conv, kAudioConverterEncodeBitRate, sizeof bits, &bits);
      }
      NSMutableData *one = [fifo subdataWithRange:NSMakeRange(0, 960 * 8)].mutableCopy;
      uint8_t pkt[4000]; AudioStreamPacketDescription desc; UInt32 count = 1;
      AudioBufferList ol = {1, {{2, sizeof pkt, pkt}}};
      OSStatus bad = AudioConverterFillComplexBuffer(conv, feed, (__bridge void *)one, &count, &ol, &desc);
      [fifo replaceBytesInRange:NSMakeRange(0, 960 * 8) withBytes:NULL length:0];
      if (bad && bad != -1) { say([NSString stringWithFormat:@"Opus: %d", (int)bad]); continue; }
      if (!count) continue;
      uint16_t len = CFSwapInt16HostToBig((uint16_t)desc.mDataByteSize);
      [packets appendBytes:&len length:2]; [packets appendBytes:pkt + desc.mStartOffset length:desc.mDataByteSize];
    } else {   // plain: one channel, half the rate
      int16_t s[480]; const float *x = fifo.bytes;
      for (int i = 0; i < 480; i++) { float v = (x[4 * i] + x[4 * i + 1] + x[4 * i + 2] + x[4 * i + 3]) / 4; s[i] = (int16_t)CFSwapInt16HostToLittle((uint16_t)(int16_t)(MAX(-1, MIN(1, v)) * 32767)); }
      [fifo replaceBytesInRange:NSMakeRange(0, 960 * 8) withBytes:NULL length:0];
      uint16_t len = CFSwapInt16HostToBig(960);
      [packets appendBytes:&len length:2]; [packets appendBytes:s length:960];
    }
    if (++packetCount >= 2) { uint8_t h[2] = {'A', opus ? 1 : 2}; sendSealed([NSData dataWithBytes:h length:2], [packets copy]); packets.length = 0; packetCount = 0; }
  }
}

// -- the pointer: its place when someone else moves it, and its shape --
- (void)pointer {
  if (CGRectIsEmpty(bounds)) return;   // (not known yet: a place in nothing isn't a number, and a timer that fails once is never called again)
  CGEventRef e = CGEventCreate(NULL); if (!e) return;
  CGPoint p = CGEventGetLocation(e); CFRelease(e);
  BOOL on = CGRectContainsPoint(bounds, p);
  if ((fabs(p.x - toldAt.x) + fabs(p.y - toldAt.y) > 0.4 || on != toldOn) && now() - lastMove > 0.25) {
    toldAt = p; toldOn = on;
    tell(@{@"t": @"at", @"x": @(round((p.x - bounds.origin.x) / bounds.size.width * 1e5) / 1e5), @"y": @(round((p.y - bounds.origin.y) / bounds.size.height * 1e5) / 1e5), @"on": @(on)});
  }
  static int turn = 0; if (++turn % 2) return;
  @autoreleasepool {
    NSCursor *c = NSCursor.currentSystemCursor; NSImage *i = c.image; if (!i) return;
    NSSize s = i.size; NSRect r = NSMakeRect(0, 0, s.width, s.height);
    CGImageRef g = [i CGImageForProposedRect:&r context:nil hints:@{NSImageHintCTM: [NSAffineTransform transform]}];
    if (!g || s.width < 1 || s.width > 256) return;
    NSData *raw = CFBridgingRelease(CGDataProviderCopyData(CGImageGetDataProvider(g)));
    uint8_t h[32]; CC_SHA256(raw.bytes, (CC_LONG)raw.length, h);
    NSString *name = [NSString stringWithFormat:@"%02x%02x%02x%02x%02x%02x-%d-%d", h[0], h[1], h[2], h[3], h[4], h[5], (int)c.hotSpot.x, (int)c.hotSpot.y];
    if ([name isEqual:toldShape]) return;
    NSMutableDictionary *m = [@{@"t": @"shape", @"id": name} mutableCopy];
    if (![shapes containsObject:name]) {
      // The sharpest one there is, up to twice its size.
      NSImageRep *best = nil;
      for (NSImageRep *x in i.representations) if ([x isKindOfClass:[NSBitmapImageRep class]] && x.pixelsWide <= s.width * 2.1 && x.pixelsWide > best.pixelsWide) best = x;
      NSBitmapImageRep *rep = best ? (NSBitmapImageRep *)best : [[NSBitmapImageRep alloc] initWithCGImage:g];
      NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
      if (!png || png.length > 120000) png = [[[NSBitmapImageRep alloc] initWithCGImage:g] representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
      if (!png || png.length > 120000) return;
      [shapes addObject:name];
      m[@"png"] = [png base64EncodedStringWithOptions:0]; m[@"w"] = @(s.width); m[@"h"] = @(s.height); m[@"x"] = @(c.hotSpot.x); m[@"y"] = @(c.hotSpot.y);
    }
    toldShape = name; tell(m);
  }
}

// -- pressing --
- (CGPoint)place:(NSDictionary *)m {
  double x = MAX(0, MIN(1, num(m[@"x"]))), y = MAX(0, MIN(1, num(m[@"y"])));
  return CGPointMake(bounds.origin.x + MIN(x * bounds.size.width, bounds.size.width - 0.5), bounds.origin.y + MIN(y * bounds.size.height, bounds.size.height - 0.5));
}
- (void)mouse:(CGEventType)type button:(int)b clicks:(int)n {
  CGEventRef e = CGEventCreateMouseEvent(src, type, at, (CGMouseButton)b); if (!e) return;
  CGEventSetFlags(e, mods);
  if (n) CGEventSetIntegerValueField(e, kCGMouseEventClickState, n);
  CGEventPost(kCGHIDEventTap, e); CFRelease(e);
}
- (void)moveTo:(NSDictionary *)m {
  CGPoint p = [self place:m]; CGPoint was = at; at = p; lastMove = now();
  CGEventType type = buttons & 1 ? kCGEventLeftMouseDragged : buttons & 2 ? kCGEventRightMouseDragged : buttons ? kCGEventOtherMouseDragged : kCGEventMouseMoved;
  CGEventRef e = CGEventCreateMouseEvent(src, type, p, buttons & 1 ? kCGMouseButtonLeft : buttons & 2 ? kCGMouseButtonRight : buttons & 4 ? kCGMouseButtonCenter : kCGMouseButtonLeft); if (!e) return;
  CGEventSetFlags(e, mods);
  CGEventSetIntegerValueField(e, kCGMouseEventDeltaX, (int64_t)lround(p.x - was.x)); CGEventSetIntegerValueField(e, kCGMouseEventDeltaY, (int64_t)lround(p.y - was.y));
  CGEventPost(kCGHIDEventTap, e); CFRelease(e);
}
- (void)button:(NSDictionary *)m down:(BOOL)down {
  int b = MAX(0, MIN(4, (int)num(m[@"b"])));
  if (m[@"m"]) [self modsTo:(int)num(m[@"m"])];
  if (!down && !(buttons & (1 << b))) return;
  if (m[@"x"]) { CGPoint p = [self place:m]; if (fabs(p.x - at.x) + fabs(p.y - at.y) > 0.2) [self moveTo:m]; }
  lastMove = now();
  if (down) buttons |= 1 << b; else buttons &= ~(1 << b);
  [self mouse:b == 0 ? (down ? kCGEventLeftMouseDown : kCGEventLeftMouseUp) : b == 1 ? (down ? kCGEventRightMouseDown : kCGEventRightMouseUp) : (down ? kCGEventOtherMouseDown : kCGEventOtherMouseUp) button:b clicks:MAX(1, MIN(4, (int)num(m[@"n"])))];
}
- (void)wheel:(NSDictionary *)m {
  if (m[@"m"]) [self modsTo:(int)num(m[@"m"])];
  double dx = MAX(-4000, MIN(4000, num(m[@"dx"]))), dy = MAX(-4000, MIN(4000, num(m[@"dy"])));
  CGEventRef e = CGEventCreateScrollWheelEvent2(src, kCGScrollEventUnitPixel, 2, (int32_t)lround(-dy), (int32_t)lround(-dx), 0); if (!e) return;
  CGEventSetIntegerValueField(e, kCGScrollWheelEventIsContinuous, 1);
  CGEventSetLocation(e, at); CGEventSetFlags(e, mods);
  CGEventPost(kCGHIDEventTap, e); CFRelease(e);
}
// The modifier keys: 1 ⇧, 2 ⌃, 4 ⌥, 8 ⌘, 16 fn. What's held is set to this, so none stays stuck.
- (void)modsTo:(int)want {
  static const struct { int bit; CGKeyCode key; CGEventFlags flag; } all[] = {{1, 56, kCGEventFlagMaskShift | 0x2}, {2, 59, kCGEventFlagMaskControl | 0x1}, {4, 58, kCGEventFlagMaskAlternate | 0x20}, {8, 55, kCGEventFlagMaskCommand | 0x8}, {16, 63, kCGEventFlagMaskSecondaryFn}};
  for (int i = 0; i < 5; i++) {
    BOOL is = (mods & all[i].flag) == all[i].flag, should = (want & all[i].bit) != 0;
    if (is == should) continue;
    mods = should ? mods | all[i].flag : mods & ~all[i].flag;
    CGEventRef e = CGEventCreateKeyboardEvent(src, all[i].key, should); if (!e) continue;
    CGEventSetType(e, kCGEventFlagsChanged); CGEventSetFlags(e, mods);
    CGEventPost(kCGHIDEventTap, e); CFRelease(e);
  }
}
- (void)tap:(CGKeyCode)c down:(BOOL)down again:(BOOL)again text:(NSString *)s {
  CGEventRef e = CGEventCreateKeyboardEvent(src, c, down); if (!e) return;
  CGEventSetFlags(e, (CGEventGetFlags(e) & (kCGEventFlagMaskNumericPad | kCGEventFlagMaskSecondaryFn)) | mods);
  if (again) CGEventSetIntegerValueField(e, kCGKeyboardEventAutorepeat, 1);
  if (s.length && !(mods & (kCGEventFlagMaskCommand | kCGEventFlagMaskControl))) { UniChar u[8]; NSUInteger n = MIN(s.length, 8u); [s getCharacters:u range:NSMakeRange(0, n)]; CGEventKeyboardSetUnicodeString(e, n, u); }
  CGEventPost(kCGHIDEventTap, e); CFRelease(e);
}
- (void)key:(NSDictionary *)m {
  int c = (int)num(m[@"c"]); BOOL down = num(m[@"on"]) != 0;
  if (c < 0 || c > 255) return;
  if (m[@"m"]) [self modsTo:(int)num(m[@"m"])];
  lastKey = now();
  if (!down && ![held containsObject:@(c)]) return;
  if (down) [held addObject:@(c)]; else [held removeObject:@(c)];
  [self tap:(CGKeyCode)c down:down again:num(m[@"r"]) != 0 text:str(m[@"u"])];
}
- (void)type:(NSString *)s {
  lastKey = now();
  if (s.length > 20000) s = [s substringToIndex:20000];
  CGEventFlags was = mods; mods = 0;
  for (NSUInteger i = 0; i < s.length;) {
    NSRange r = [s rangeOfComposedCharacterSequencesForRange:NSMakeRange(i, MIN(16u, s.length - i))];
    if ([s characterAtIndex:i] == '\n') { [self tap:36 down:YES again:NO text:nil]; [self tap:36 down:NO again:NO text:nil]; i++; usleep(4000); continue; }
    NSUInteger nl = [s rangeOfString:@"\n" options:0 range:r].location; if (nl != NSNotFound) r.length = nl - r.location;
    UniChar u[64]; NSUInteger n = MIN(r.length, 64u); [s getCharacters:u range:NSMakeRange(r.location, n)];
    for (int d = 1; d >= 0; d--) { CGEventRef e = CGEventCreateKeyboardEvent(src, 49, d); if (!e) break; CGEventSetFlags(e, 0); CGEventKeyboardSetUnicodeString(e, n, u); CGEventPost(kCGHIDEventTap, e); CFRelease(e); }
    i = r.location + n; usleep(4000);
  }
  mods = was;
}
- (void)paste:(NSString *)s press:(BOOL)press {
  NSPasteboard *p = NSPasteboard.generalPasteboard;
  [p clearContents]; [p setString:s forType:NSPasteboardTypeString]; clip = p.changeCount;
  if (!press) return;
  int was = (mods & kCGEventFlagMaskShift ? 1 : 0) | (mods & kCGEventFlagMaskControl ? 2 : 0) | (mods & kCGEventFlagMaskAlternate ? 4 : 0) | (mods & kCGEventFlagMaskCommand ? 8 : 0);
  [self modsTo:8]; [self tap:9 down:YES again:NO text:nil]; [self tap:9 down:NO again:NO text:nil]; [self modsTo:was];
}
- (void)media:(int)k {   // the keys with pictures: 0 louder, 1 quieter, 7 mute, 16 play, 17 next, 18 back, 2/3 brighter/darker
  if (k < 0 || k > 23) return;
  for (int up = 0; up < 2; up++) {
    NSEvent *e = [NSEvent otherEventWithType:NSEventTypeSystemDefined location:NSZeroPoint modifierFlags:(up ? 0xb00 : 0xa00) timestamp:0 windowNumber:0 context:nil subtype:8 data1:(k << 16) | ((up ? 0xb : 0xa) << 8) data2:-1];
    if (e.CGEvent) CGEventPost(kCGHIDEventTap, e.CGEvent);
  }
}
- (void)letGo {
  for (NSNumber *c in held.allObjects) [self tap:(CGKeyCode)c.intValue down:NO again:NO text:nil];
  [held removeAllObjects]; [self modsTo:0];
  for (int b = 0; b < 5; b++) if (buttons & (1 << b)) [self button:@{@"b": @(b), @"n": @1} down:NO];
}
- (void)lock {
  [self letGo]; unlockedHere = NO;
  if (lockNow()) return;
  [self modsTo:10]; [self tap:12 down:YES again:NO text:nil]; [self tap:12 down:NO again:NO text:nil]; [self modsTo:0];   // ⌃⌘Q
}
- (void)unlock:(NSString *)s {
  if (!isLocked()) { tell(@{@"t": @"unlock", @"ok": @YES}); return; }
  lastKey = now();
  IOPMAssertionDeclareUserActivity(CFSTR("Saints Screen"), kIOPMUserActiveLocal, &touched);
  [self letGo];
  // What was half typed goes, and a display that's off comes on. (Not with Esc: on the lock screen that turns the display off.)
  [self modsTo:1]; [self modsTo:0];
  [self tap:51 down:YES again:NO text:nil]; [self tap:51 down:NO again:NO text:nil];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (CGDisplayIsAsleep(CGMainDisplayID()) ? 2500 : 700) * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
    [self modsTo:8]; [self tap:0 down:YES again:NO text:nil]; [self tap:0 down:NO again:NO text:nil]; [self modsTo:0];   // all of it
    [self tap:51 down:YES again:NO text:nil]; [self tap:51 down:NO again:NO text:nil]; usleep(60000);
    [self type:s]; [self tap:36 down:YES again:NO text:nil]; [self tap:36 down:NO again:NO text:nil];
    __block int left = 24;
    [NSTimer scheduledTimerWithTimeInterval:0.25 repeats:YES block:^(NSTimer *t) { BOOL ok = !isLocked(); if (ok || --left <= 0) { [t invalidate]; tell(@{@"t": @"unlock", @"ok": @(ok)}); } }];
  });
}
@end

// ---- Reading ----
static BOOL readAll(void *p, size_t n) { uint8_t *b = p; while (n) { ssize_t r = read(0, b, n); if (r < 0 && errno == EINTR) continue; if (r <= 0) return NO; b += r; n -= (size_t)r; } return YES; }
static void listen_(Screen *s, NSData *key) {
  BOOL met = NO;
  while (1) { @autoreleasepool {
    uint8_t h[5]; uint32_t n;
    if (!readAll(h, 5)) break;
    memcpy(&n, h, 4); n = CFSwapInt32BigToHost(n);
    if (n < 1 || n > IN_MAX) break;
    NSMutableData *d = [NSMutableData dataWithLength:n - 1];
    if (!readAll(d.mutableBytes, d.length)) break;
    if (h[4] == 1) { NSDictionary *m = [NSJSONSerialization JSONObjectWithData:d options:0 error:nil]; if ([m isKindOfClass:[NSDictionary class]]) [s allow:m]; continue; }
    const uint8_t *b = d.bytes;
    if (!met) {
      if (!greet(d, key)) { uint8_t no[2] = {1, 0}; NSData *r = [NSData dataWithBytes:no length:2]; sleep(1); dispatch_sync(outQ, ^{ put(0, r); }); say(@"someone without the screen key was turned away"); _exit(0); }
      met = YES; continue;
    }
    NSData *p = d.length > 1 && b[0] == 2 ? unseal(b + 1, d.length - 1) : nil;
    if (!p) { say(@"a message was changed on its way: the visit ends"); break; }
    if (p.length < 2 || ((const uint8_t *)p.bytes)[0] != 'J') continue;
    NSDictionary *m = [NSJSONSerialization JSONObjectWithData:[p subdataWithRange:NSMakeRange(1, p.length - 1)] options:0 error:nil];
    if ([m isKindOfClass:[NSDictionary class]]) dispatch_async(dispatch_get_main_queue(), ^{ [s ask:m]; });
  } }
  dispatch_async(dispatch_get_main_queue(), ^{ [s gone]; });
}

@interface First : NSObject <SCStreamOutput>
@property (copy) void (^done)(void);
@end
@implementation First
- (void)stream:(SCStream *)s didOutputSampleBuffer:(CMSampleBufferRef)b ofType:(SCStreamOutputType)type { if (self.done) { self.done(); self.done = nil; } }
@end

int main(int argc, const char **argv) {
  @autoreleasepool {
    NSString *what = argc > 1 ? @(argv[1]) : @"";
    if ([what isEqual:@"--check"] || [what isEqual:@"--ask"]) {
      BOOL ask = [what isEqual:@"--ask"], see = maySee(), press = mayPress();
      if (ask && !see && !(argc > 2 && !strcmp(argv[2], "control"))) CGRequestScreenCaptureAccess();
      if (ask && !press && argc > 2 && !strcmp(argv[2], "control")) AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)@{(__bridge id)kAXTrustedCheckOptionPrompt: @YES});
      printf("{\"screen\":%s,\"control\":%s,\"locked\":%s}\n", see ? "true" : "false", press ? "true" : "false", isLocked() ? "true" : "false");
      return 0;
    }
    if ([what isEqual:@"--try"]) {   // one picture: macOS asks its own question about that (Allow) while someone is at the Mac
      __block int got = 2;
      dispatch_semaphore_t done = dispatch_semaphore_create(0);
      [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent *c, NSError *e) {
        if (!c.displays.count) { got = 1; dispatch_semaphore_signal(done); return; }
        static First *f; f = [First new]; f.done = ^{ got = 0; dispatch_semaphore_signal(done); };
        SCStreamConfiguration *o = [SCStreamConfiguration new]; o.width = 320; o.height = 200;
        static SCStream *s; s = [[SCStream alloc] initWithFilter:[[SCContentFilter alloc] initWithDisplay:c.displays.firstObject excludingWindows:@[]] configuration:o delegate:nil];
        [s addStreamOutput:f type:SCStreamOutputTypeScreen sampleHandlerQueue:dispatch_queue_create("try", NULL) error:nil];
        [s startCaptureWithCompletionHandler:^(NSError *bad) { if (bad) { say([NSString stringWithFormat:@"no picture yet: %@ %ld", bad.domain, (long)bad.code]); got = 1; dispatch_semaphore_signal(done); } }];
      }];
      dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC));
      return got;
    }
    if ([what isEqual:@"--lock"]) { Screen *s = [Screen new]; [s lock]; usleep(300000); return 0; }
    if (![what isEqual:@"--view"] || argc < 3) return 64;
    NSData *key = [NSData dataWithContentsOfFile:@(argv[2])];
    if (key.length < 32) return 65;
    screenKey = key;
    outQ = dispatch_queue_create("out", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
    signal(SIGPIPE, SIG_IGN);
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    NSProcessInfo *pi = NSProcessInfo.processInfo;
    id busy = [pi beginActivityWithOptions:NSActivityUserInitiated | NSActivityLatencyCritical reason:@"Saints Screen"]; (void)busy;
    Screen *s = [Screen new];
    if (argc > 3 && !strcmp(argv[3], "relock")) [s relock];
    onBroken = ^{ [s gone]; };
    signal(SIGTERM, SIG_IGN);
    dispatch_source_t term = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(term, ^{ tell(@{@"t": @"end", @"why": @"elsewhere"}); [s end:LEFT]; });
    dispatch_resume(term);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, HELLO_S * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ if (![s isOpen]) _exit(0); });
    dispatch_queue_attr_t top = dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0);
    dispatch_async(dispatch_queue_create("in", top), ^{ listen_(s, key); });
    [NSApp run];
  }
  return 0;
}
