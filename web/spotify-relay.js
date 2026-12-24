// Spotify's player, carried by the Worker, for the downloaded file: which
// hosts, and what they're told. How it works is in web/relay.js.

import { makeRelay } from './relay.js';
export { RELAY_CSP } from './relay.js';

export const RELAY = '/spotify/r/';
const SDK_HOST = 'sdk.scdn.co';
export const { relay, relayHost, relayShim } = makeRelay({
  name: 'Spotify', base: RELAY, sdkHost: SDK_HOST, testVar: 'SPOTIFY_RELAY_TEST',
  hosts: '^(?:(?:[a-z0-9-]+\\.)+(?:spotify\\.com|scdn\\.co|spotifycdn\\.com|spotifycdn\\.net|pscdn\\.co)|audio[a-z0-9-]*-spotify-com\\.akamaized\\.net)$',
  // Spotify's websites and sign-in pages are never served from our address.
  never: /^(?:accounts|challenge|www|open|developer|support|payments?|artists|ads)\.spotify\.com$/,
  // Where Spotify's player really comes from, as it says on any website.
  origin: () => 'https://' + SDK_HOST
});
