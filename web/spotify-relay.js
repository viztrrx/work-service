// Spotify's player, carried by the Worker, for the downloaded file: which
// hosts, and what they're told. How it works is in web/relay.js.

import { makeRelay } from './relay.js';
import { soundCode } from './spotify-sound.js';
export { RELAY_CSP } from './relay.js';

export const RELAY = '/spotify/r/';
const SDK_HOST = 'sdk.scdn.co';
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
  pageCode: RATE + soundCode,
  hosts: '^(?:(?:[a-z0-9-]+\\.)+(?:spotify\\.com|scdn\\.co|spotifycdn\\.com|spotifycdn\\.net|pscdn\\.co)|audio[a-z0-9-]*-spotify-com\\.akamaized\\.net)$',
  // Spotify's websites and sign-in pages are never served from our address.
  never: /^(?:accounts|challenge|www|open|developer|support|payments?|artists|ads)\.spotify\.com$/,
  // Where Spotify's player really comes from, as it says on any website.
  origin: () => 'https://' + SDK_HOST
});
