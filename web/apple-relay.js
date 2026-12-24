// Apple Music's player, carried by the Worker, for the downloaded file: which
// hosts, and what they're told. How it works is in web/relay.js.
//
// The file never holds a key. Its player is started with placeholders that
// look like Apple's two tokens and open nothing; the Worker puts the real ones
// in on the way out, and only towards Apple's music servers.

import { makeRelay } from './relay.js';
export { RELAY_CSP } from './relay.js';

export const RELAY = '/apple/r/';
export const SDK_HOST = 'js-cdn.music.apple.com';
// Apple's servers that take the two tokens.
const TOKEN_HOST = /^(?:api\.music|amp-api\.music|amp-api-edge\.music|play\.music|buy\.music|play\.itunes|play-edge\.itunes|buy\.itunes|universal-activity-service\.itunes)\.apple\.com$/;
const USER_TOKEN = /^(?:x-apple-)?(?:music|media)-user-token$/i;

export const { relay, relayHost, relayShim } = makeRelay({
  name: 'Apple Music', base: RELAY, sdkHost: SDK_HOST, testVar: 'APPLE_RELAY_TEST', rename: false, lists: true,
  hosts: '^(?:(?:[a-z0-9-]+\\.)*(?:music|itunes)\\.apple\\.com|(?:[a-z0-9-]+\\.)+mzstatic\\.com|xp\\.apple\\.com)$',
  // Apple's websites and sign-in pages are never served from our address.
  never: /^(?:(?:music|itunes|authorize\.music|auth\.music|embed\.music|beta\.music|classical\.music|geo\.music|geo\.itunes|apps\.itunes|artists?\.music|tools\.music|linkmaker\.itunes)\.apple\.com)$/,
  blocked: /webPlayerLogout|renewMusicToken/i,   // would end or change the sign-in kept here
  origin: (self) => self,   // MusicKit runs on this Worker's own page
  headers(headers, host, real) {
    const swap = TOKEN_HOST.test(host);
    for (const k of [...headers.keys()]) {
      if (USER_TOKEN.test(k)) { if (swap) headers.set(k, real.user); else headers.delete(k); }
      else if (k === 'authorization') { if (swap) headers.set(k, 'Bearer ' + real.developer); else headers.delete(k); }
    }
  }
});
