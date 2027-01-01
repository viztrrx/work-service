// Spotify's player, carried by the Worker, for the downloaded file and the web
// app: which hosts, and what they're told. How it works is in web/relay.js.

import { RELAY_CSP, makeRelay } from './relay.js';
import { soundCode } from './spotify-sound.js';
import { cardCode } from './spotify-card.js';
export { RELAY_CSP };

export const RELAY = '/spotify/r/';
const SDK_HOST = 'sdk.scdn.co';
// The web app's. An iPhone plays a song from a list of addresses at Spotify
// that it opens by itself, where no code of ours can turn them into ours. So
// there, and only for sound, Spotify's own hosts may be reached. In the
// downloaded file they never are.
export const APP_CSP = RELAY_CSP.replace("media-src 'self'", "media-src 'self' https://*.scdn.co https://*.spotifycdn.com https://*.spotifycdn.net https://*.pscdn.co https://*.akamaized.net");
// Spotify's player starts a song in the quality the browser's own guess of the
// connection allows, until it has measured it. That guess is often far too low
// just after waking up or changing networks, and then the first song sounds
// worse than it has to. So it isn't taken below what the best quality needs,
// except when the person has asked their browser to save data.
const RATE = `(function(){try{
  var P=self.NetworkInformation&&NetworkInformation.prototype,d=P&&Object.getOwnPropertyDescriptor(P,'downlink');
  if(d&&d.get)Object.defineProperty(P,'downlink',{configurable:true,enumerable:true,get:function(){var v=d.get.call(this);return this.saveData?v:Math.max(v||0,1.5);}});
}catch(e){}})();`;
export const { relay, relayHost, relayShim } = makeRelay({
  name: 'Spotify', base: RELAY, sdkHost: SDK_HOST, testVar: 'SPOTIFY_RELAY_TEST',
  pageCode: RATE + soundCode + cardCode,
  hosts: '^(?:(?:[a-z0-9-]+\\.)+(?:spotify\\.com|scdn\\.co|spotifycdn\\.com|spotifycdn\\.net|pscdn\\.co)|audio[a-z0-9-]*-spotify-com\\.akamaized\\.net)$',
  // Spotify's websites and sign-in pages are never served from our address.
  never: /^(?:accounts|challenge|www|open|developer|support|payments?|artists|ads)\.spotify\.com$/,
  // Where Spotify's player really comes from, as it says on any website.
  origin: () => 'https://' + SDK_HOST
});
