// Something to look at and press for tests/mac/real-screen.py: a blue window over the whole screen with a white
// square that moves at the screen's own speed while /tmp/target.go exists, and a page of small writing
// (what's typed goes on in it) while /tmp/target.text does. What reaches it is written to /tmp/target.log.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
static void put(NSString *s) { FILE *f = fopen("/tmp/target.log", "a"); fprintf(f, "%s\n", s.UTF8String); fclose(f); }
@interface W : NSWindow @end
@implementation W
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return YES; }
@end
@interface V : NSView @end
@implementation V { CALayer *box; NSTextField *page; double at; long ticks; double since; }
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent *)e { return YES; }
- (instancetype)initWithFrame:(NSRect)f {
  self = [super initWithFrame:f]; self.wantsLayer = YES;
  CGColorSpaceRef s = CGColorSpaceCreateWithName(kCGColorSpaceSRGB); CGFloat blue[] = {0.1, 0.2, 0.8, 1}, white[] = {1, 1, 1, 1};
  self.layer.backgroundColor = CGColorCreate(s, blue); box = [CALayer layer]; box.backgroundColor = CGColorCreate(s, white); box.frame = CGRectMake(40, 40, 200, 200); [self.layer addSublayer:box];
  NSMutableString *s_ = [NSMutableString stringWithString:@"> "]; for (int i = 0; i < 90; i++) [s_ appendFormat:@"\n%03d  The quick brown fox jumps over the lazy dog; iIl1 O0 {[(made up)]} — ÄÖÜ ß é %d", i, i * 7919];
  page = [NSTextField labelWithString:s_]; page.font = [NSFont monospacedSystemFontOfSize:10 weight:NSFontWeightRegular]; page.drawsBackground = YES; page.backgroundColor = [NSColor colorWithSRGBRed:0.99 green:0.99 blue:0.97 alpha:1]; page.textColor = [NSColor colorWithSRGBRed:0.1 green:0.1 blue:0.12 alpha:1];
  page.frame = NSMakeRect(f.size.width * 0.3, 20, f.size.width * 0.68, f.size.height - 40); page.hidden = YES; [self addSubview:page];
  return self;
}
- (void)viewDidMoveToWindow { CADisplayLink *l = [self displayLinkWithTarget:self selector:@selector(tick:)]; [l addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes]; }
- (void)tick:(CADisplayLink *)l {
  page.hidden = access("/tmp/target.text", F_OK) != 0;
  if (access("/tmp/target.go", F_OK)) { since = 0; return; }
  double t = CACurrentMediaTime(); if (!since) { since = t; ticks = 0; } ticks++;
  if (t - since > 2) { put([NSString stringWithFormat:@"speed %.1f", ticks / (t - since)]); since = t; ticks = 0; }
  at += 7; if (at > self.bounds.size.width - 240) at = 0;
  [CATransaction begin]; [CATransaction setDisableActions:YES]; box.frame = CGRectMake(40 + at, 40 + fmod(at, 300), 200, 200); [CATransaction commit];
}
- (NSString *)flags:(NSEvent *)e { NSEventModifierFlags f = e.modifierFlags; return [NSString stringWithFormat:@"%s%s%s%s", f & NSEventModifierFlagShift ? "S" : "", f & NSEventModifierFlagControl ? "C" : "", f & NSEventModifierFlagOption ? "O" : "", f & NSEventModifierFlagCommand ? "M" : ""]; }
- (void)m:(NSString *)n e:(NSEvent *)e { NSPoint p = [self convertPoint:e.locationInWindow fromView:nil]; put([NSString stringWithFormat:@"%@ %.0f %.0f b%ld n%ld %@", n, p.x, self.bounds.size.height - p.y, (long)e.buttonNumber, (long)e.clickCount, [self flags:e]]); }
- (void)mouseDown:(NSEvent *)e { [self m:@"down" e:e]; }
- (void)mouseUp:(NSEvent *)e { [self m:@"up" e:e]; }
- (void)mouseDragged:(NSEvent *)e { [self m:@"drag" e:e]; }
- (void)rightMouseDown:(NSEvent *)e { [self m:@"rdown" e:e]; }
- (void)rightMouseUp:(NSEvent *)e { [self m:@"rup" e:e]; }
- (void)otherMouseDown:(NSEvent *)e { [self m:@"odown" e:e]; }
- (void)otherMouseUp:(NSEvent *)e { [self m:@"oup" e:e]; }
- (void)scrollWheel:(NSEvent *)e { put([NSString stringWithFormat:@"wheel %.0f %.0f", e.scrollingDeltaX, e.scrollingDeltaY]); }
- (void)keyDown:(NSEvent *)e { if (!page.hidden) page.stringValue = [page.stringValue stringByReplacingCharactersInRange:NSMakeRange(2, 0) withString:e.characters]; put([NSString stringWithFormat:@"key %d “%@” %@%s", e.keyCode, e.characters, [self flags:e], e.isARepeat ? " again" : ""]); }
- (void)keyUp:(NSEvent *)e { put([NSString stringWithFormat:@"keyup %d", e.keyCode]); }
- (BOOL)performKeyEquivalent:(NSEvent *)e { put([NSString stringWithFormat:@"short %d “%@” %@", e.keyCode, e.charactersIgnoringModifiers, [self flags:e]]); return YES; }
- (void)flagsChanged:(NSEvent *)e { put([NSString stringWithFormat:@"flags %@", [self flags:e]]); }
- (void)resetCursorRects { [self addCursorRect:NSMakeRect(0, self.bounds.size.height / 2, self.bounds.size.width, self.bounds.size.height / 2) cursor:NSCursor.crosshairCursor]; }
@end
int main(void) { @autoreleasepool {
  [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
  NSRect f = NSScreen.mainScreen.frame; f.size.height -= 30;
  W *w = [[W alloc] initWithContentRect:f styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  w.contentView = [[V alloc] initWithFrame:NSMakeRect(0, 0, f.size.width, f.size.height)]; [w makeFirstResponder:w.contentView]; [w makeKeyAndOrderFront:nil]; [NSApp activateIgnoringOtherApps:YES];
  put([NSString stringWithFormat:@"here %.0f %.0f", f.size.width, f.size.height]); [NSApp run];
} return 0; }
