// What runs beside Spotify's player in the downloaded file (and in the web app
// when the equalizer is on): the equalizer, mono sound, and a look at whether
// the music really moves. It goes into each of the player's pages after the
// relay's shim (web/relay.js, pageCode).
//
// Spotify's player keeps its audio element to itself, so it's noticed when it
// starts to play. Nothing touches the sound until the equalizer (or mono) is
// turned on: only then does the element's output go through the filters below.
// The song itself stays protected: the browser unlocks it, and only what would
// come out of the speakers passes through here. Nothing is kept.
//
// The player page (web/spotify.js) holds `saintsHub`, and the SDK's own frame
// inside it uses that one, since both are on this Worker's address:
//   set({ on, gains, mono, sure })  the settings; sure: known to work here
//   say(what)     told 'on' (sound comes through the filters), 'silent' (this
//                 browser gives out nothing for protected sound) or 'failed'
//   poke()        a tap: sound may start now
//   clock()       where the audio element is, in ms, or null if there is none
//
// Old-style JavaScript in a string: a bundler must not touch it.

// Six bands, like Spotify's own equalizer: [the band, filter, its frequency, Q].
// The outer two are shelves that are nearly all the way up or down at the band.
export const BANDS = [
  [60, 'lowshelf', 105, 1],
  [150, 'peaking', 150, 1],
  [400, 'peaking', 400, 1],
  [1000, 'peaking', 1000, 1],
  [2400, 'peaking', 2400, 0.9],
  [15000, 'highshelf', 8000, 1]
];
export const MAX_DB = 12;

export const soundCode = `(function(){'use strict';
var G=self;
if(!G.document||!G.HTMLMediaElement)return;
var hub=null;
try{if(parent!==G)hub=parent.saintsHub||null;}catch(e){}
if(!hub){
  hub=G.saintsHub={want:null,els:[],fns:[],say:function(){},
    set:function(v){hub.want=v;hub.run('tune');},
    poke:function(){hub.run('wake');},
    run:function(n){hub.fns.forEach(function(f){try{f[n]();}catch(e){}});},
    clock:function(){
      var best=null;
      hub.els=hub.els.filter(function(el){try{return !!el.ownerDocument.defaultView;}catch(e){return false;}});
      hub.els.forEach(function(el){if(!el.paused&&!el.ended&&(best===null||el.currentTime>best))best=el.currentTime;});
      return best===null?(hub.els.length?-1:null):Math.round(best*1000);
    }};
}
var B=${JSON.stringify(BANDS)},MAX=${MAX_DB},C=null,mine=[],known=new WeakMap(),pre,mix,bands,trial,F,play=HTMLMediaElement.prototype.play;
function wanted(){var w=hub.want;return !!(w&&(w.on||w.mono));}
function gains(){var w=hub.want;return B.map(function(b,i){var g=w&&w.on&&w.gains?Number(w.gains[i])||0:0;return Math.max(-MAX,Math.min(MAX,g));});}
function build(){
  C=new (G.AudioContext||G.webkitAudioContext)({latencyHint:'playback'});
  pre=C.createGain();mix=C.createGain();mix.channelInterpretation='speakers';
  function row(){return B.map(function(b){var f=C.createBiquadFilter();f.type=b[1];f.frequency.value=b[2];f.Q.value=b[3];f.gain.value=0;return f;});}
  bands=row();trial=row();   // trial: only to work out how loud a setting gets
  F=new Float32Array(120);for(var i=0;i<F.length;i++)F[i]=20*Math.pow(1000,i/(F.length-1));
  var at=pre;bands.forEach(function(f){at.connect(f);at=f;});at.connect(mix);mix.connect(C.destination);
  C.onstatechange=function(){if(C.state==='running')tune();else if(wanted()||mine.some(function(m){return m.src;}))setTimeout(wake,300);};
}
// Raising a band could push loud songs past the limit and make them crackle.
// So everything is lowered by as much as the loudest spot was raised.
function room(g){
  if(!g.some(function(x){return x>0;}))return 1;
  var sum=new Float32Array(F.length),mag=new Float32Array(F.length),ph=new Float32Array(F.length),top=0;
  trial.forEach(function(f,i){f.gain.value=g[i];f.getFrequencyResponse(F,mag,ph);for(var k=0;k<sum.length;k++)sum[k]+=20*Math.log(mag[k])/Math.LN10;});
  for(var k=0;k<sum.length;k++)top=Math.max(top,sum[k]);
  return top>0?Math.pow(10,-(top+.5)/20):1;
}
function slide(p,v){p.cancelScheduledValues(C.currentTime);p.setTargetAtTime(v,C.currentTime,.02);}   // no clicks
function tune(){
  if(wanted()){if(!C){try{build();}catch(e){C=null;hub.say('failed');return;}}mine.forEach(join);}
  if(!C)return;
  var g=gains(),mono=!!(hub.want&&hub.want.mono);
  bands.forEach(function(f,i){slide(f.gain,g[i]);});slide(pre.gain,room(g));
  mix.channelCount=mono?1:2;mix.channelCountMode=mono?'explicit':'max';
}
// Until this page may make sound the filters are asleep, and an element joined
// to sleeping filters is silent. So it's joined once they run.
function wake(){if(C&&C.state!=='running'&&C.state!=='closed'){var p=C.resume();if(p&&p.catch)p.catch(function(){});}}
function join(m){
  if(m.src||m.bad)return;
  if(C.state!=='running'){wake();return;}
  try{m.src=C.createMediaElementSource(m.el);}catch(e){m.bad=true;hub.say('failed');return;}
  m.src.connect(pre);
  if(hub.want&&hub.want.sure)hub.say('on');else listen(m);
}
// Does anything come out? Some browsers give nothing for protected sound.
function listen(m){
  var tap=C.createAnalyser(),buf=new Float32Array(tap.fftSize),was=m.el.currentTime,quiet=0,t;
  m.src.connect(tap);
  function end(what){clearInterval(t);try{m.src.disconnect(tap);}catch(e){}hub.say(what);}
  t=setInterval(function(){
    var now=m.el.currentTime,moved=now-was;was=now;
    tap.getFloatTimeDomainData(buf);
    for(var i=0;i<buf.length;i++)if(buf[i]!==0){end('on');return;}
    if(C.state==='running'&&!m.el.paused&&moved>.1&&!m.el.muted&&m.el.volume>0&&m.el.duration>10&&(quiet+=.4)>=6)end('silent');
  },400);
}
hub.fns.push({tune:tune,wake:wake});
HTMLMediaElement.prototype.play=function(){
  try{
    var el=this,m=known.get(el);
    if(!m){m={el:el};known.set(el,m);}
    if(mine.indexOf(m)<0){
      // A player may use a new element for each song: only a few are kept.
      if(mine.length>7)mine=mine.filter(function(x){if(!x.el.paused)return true;if(x.src){x.src.disconnect();x.off=true;}return false;});
      mine.push(m);
      if(m.off){m.src.connect(pre);m.off=false;}   // an old one that's used again
    }
    if(hub.els.indexOf(el)<0){if(hub.els.length>7)hub.els=hub.els.filter(function(x){return !x.paused;});hub.els.push(el);}
    if(wanted())tune();
  }catch(e){}
  return play.apply(this,arguments);
};
['pointerdown','keydown'].forEach(function(t){G.addEventListener(t,wake,true);});
})();`;
