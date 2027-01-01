// The music card of the phone or computer itself: the lock screen, the Dynamic
// Island, the media keys' panel. Goes into each of the player's pages after
// the equalizer (web/spotify-relay.js, pageCode).
//
// Spotify's player fills that card in by itself, with two mistakes for us:
//   - It gives the time in milliseconds where browsers count in seconds, so a
//     song of 3:13 showed as one of 53 hours, and the time ran wrong. Here the
//     card gets the real time instead, from the player page (web/spotify.js,
//     hub.where), and dragging it goes to the right spot too.
//   - The cover is an address at Spotify. Nothing may be loaded from there, so
//     it's asked for from the Worker (/spotify/img).
//
// `saintsHub` is the one web/spotify-sound.js makes. Used here:
//   where()       { pos, dur, paused } in ms, or null when nothing is on
//   run('time')   something changed: put the time on the card again
//   run('drift')  look whether the card still has it right
//
// Old-style JavaScript in a string: a bundler must not touch it.

export const cardCode = `(function(){'use strict';
var G=self,P=G.MediaSession&&G.MediaSession.prototype,MM=G.MediaMetadata,hub=null;
if(!G.document||!P)return;
try{if(parent!==G)hub=parent.saintsHub||null;}catch(e){}
hub=hub||G.saintsHub||null;
if(!hub)return;
var put=P.setPositionState,used=false,card=null;   // card: what it was told last
if(put){
  var time=function(){
    var n=used&&hub.where?hub.where():null;
    if(!n||!(n.dur>0))return;
    put.call(G.navigator.mediaSession,{duration:n.dur/1000,position:Math.max(0,Math.min(n.pos,n.dur))/1000,playbackRate:1});
    card={pos:n.pos,at:Date.now(),paused:n.paused};
  };
  // Between two calls the card counts by itself. Only if that went wrong (the
  // sound had to wait for the network) is it told again.
  var drift=function(){
    var n=used&&card&&hub.where?hub.where():null;
    if(n&&!n.paused&&Math.abs(card.pos+(card.paused?0:Date.now()-card.at)-n.pos)>700)time();
  };
  P.setPositionState=function(s){
    if(!s||s.duration===undefined){used=false;card=null;return put.apply(this,arguments);}
    used=true;time();
  };
  hub.fns.push({time:time,drift:drift});
}
if(MM){
  var ours=function(u){var s=String(u||'');return /^https:\\/\\/[^\\/]*\\b(?:scdn\\.co|spotifycdn\\.com)\\//i.test(s)?G.location.origin+'/spotify/img?u='+encodeURIComponent(s):s;};
  G.MediaMetadata=function(o){
    var c={},k;for(k in o||{})c[k]=o[k];
    if(c.artwork)c.artwork=[].map.call(c.artwork,function(a){var b={},i;for(i in a)b[i]=a[i];b.src=ours(a.src);return b;});
    return new MM(c);
  };
  G.MediaMetadata.prototype=MM.prototype;
}
})();`;
