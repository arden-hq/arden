export const CAUSTIC_FRAGMENT = `precision highp float;
uniform vec2 u_res;
uniform float u_time;
uniform float u_phase;
uniform float u_ss;
uniform float u_theme;
uniform float u_px;
uniform float uK, uGain, uFringe;
uniform vec3 uHue, uInkC;
uniform float uZoom, uSplit, uSharp, uMedium;
uniform float uGather, uBlur, uSheen, uSheenPos, uGlint, uLight;
uniform vec2 uAim, uShiftV, uTurn;
uniform vec3 uSpecCol;
#define PI 3.14159265
#define TAU 6.2831853
float gSpecA=0.0; vec3 gSpecC=vec3(0.0); vec2 gQoff=vec2(0.0);
#define LIGHT_SUBTRACTIVE 0.75
float caust(vec2 uv,float t,float scale,float sharp){
  vec2 p=mod(uv*scale*TAU,TAU)-250.0;
  vec2 i=p; float c=1.0; float inten=0.005;
  for(int n=0;n<4;n++){
    float tt=t*(1.0-(3.5/float(n+1)));
    i=p+vec2(cos(tt-i.x)+sin(tt+i.y),sin(tt-i.y)+cos(tt+i.x));
    c+=1.0/length(vec2(p.x/(sin(i.x+tt)/inten),p.y/(cos(i.y+tt)/inten)));
  }
  c/=4.0;
  c=1.17-pow(c,1.4);
  return pow(abs(c),sharp);
}
vec3 poolScene(vec2 p){
  // The web's phase is integrated by the renderer (speed x elapsed, summed per frame): a speed
  // that blends between states must never multiply a running clock, or the web lurches.
  float tt=u_phase+3.0;
  float sc=0.30*mix(0.7,1.0,clamp(u_px/120.0,0.,1.))*uZoom;
  float small=1.0-clamp((u_px-48.0)/150.0,0.0,1.0); // 1 at 24px@2x, 0 at hero
  float r=length(p);
  // lateral CA strength (scale difference per channel), grows toward the edge
  float lat=0.018*(1.0+0.5*small)*uSplit;           // exaggerate a little so it survives 24px
  // longitudinal CA: blue focuses behind the others -> softer web
  float loca=0.35*min(uSplit,2.5);
  vec2 q=p+gQoff;
  vec3 c; vec3 pool;
  float R=0.62;
  for(int k=0;k<3;k++){
    float fk=float(k)-1.0;                  // R=-1 magnified outward, B=+1 pulled inward
    float m=1.0+fk*lat*(0.35+r*1.3);
    vec2 qk=q*m+uShiftV*fk;
    // blue: defocused = average of two slightly different focal scales
    float dz=0.022*loca*step(0.5,fk);
    // Red and green have dz=0: both focal samples are identical.
    if(k<2) c[k]=caust(qk,tt,sc,uSharp);
    else c[k]=0.5*(caust(qk*(1.0+dz),tt,sc,uSharp)+caust(qk*(1.0-dz),tt,sc,uSharp));
    float rk=length(p*m+uShiftV*fk);
    float soft=0.2+0.08*loca*max(fk,0.0);
    pool[k]=smoothstep(R,R-soft,rk);
  }
  c=clamp(c,0.0,3.0);
  vec3 col=(vec3(0.05)+c*0.6*2.6)*pool;
  // pool rim: thin bright edge so the split rim fringes are visible
  for(int k=0;k<3;k++){float fk=float(k)-1.0;float m=1.0+fk*lat*1.1;
    float rk=length(p*m+uShiftV*fk); col[k]+=exp(-pow((rk-(R-0.1))/0.035,2.0))*0.025;}
  // warm tint kept, but lighter-handed so the CA carries the colour
  vec3 tint=vec3(1.0,0.97,0.93);
  // light theme is subtractive: invert the tint so a warm state prints as warm ink
  if(u_theme>0.5) tint=2.0-tint;
  return col*0.8*tint;
}
float h21(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float vn2(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*vn2(p);p=p*2.03+vec2(1.7,9.2);a*=.5;}return s;}
float mediumTime(){return u_time*0.9+u_phase*2.0;}
// Swell: a few long-crested trains from nearly one direction, crests pointed like real waves (thin
// lines where they focus light), long trains faster than short ones, bright where trains cross.
float swellLight(vec2 p){
  float t=mediumTime(); float L=0.;
  vec2 q=p+0.15*vec2(fbm(p*1.6+t*0.05),fbm(p*1.6+vec2(4.,1.)-t*0.05));
  for(int i=0;i<6;i++){
    float fi=float(i);
    float ang=0.6+0.22*(h21(vec2(fi,2.))*2.-1.);
    float k=10.+fi*3.;
    float ph=dot(vec2(cos(ang),sin(ang)),q)*k-sqrt(9.8*k)*0.2*t+fi*1.7;
    L+=exp(uSharp*0.8*(sin(ph)-1.))/(1.+fi*0.15);
  }
  L*=0.75+0.35*0.35;
  return 0.05+L*0.65+L*L*0.22;
}
vec3 mediumLight(vec2 p){
  if(uMedium<0.5) return poolScene(p);
  float r=length(p);
  float lat=0.025*uSplit;
  vec3 c;
  for(int k=0;k<3;k++){
    vec2 pk=(p+gQoff)*uZoom*(1.0+(float(k)-1.0)*lat*(0.35+r*1.3));
    c[k]=swellLight(pk);
  }
  vec3 tint=vec3(1.0,0.97,0.93);
  if(u_theme>0.5) tint=2.0-tint;
  return c*smoothstep(0.62,0.42,r)*tint*0.85;
}
// A little defocus while working: the medium averaged over two opposite taps (three samples, not seven).
vec3 blurred(vec2 p){
  vec3 s=mediumLight(p);
  if(uBlur<0.002) return s;
  vec2 o=uBlur*vec2(0.8,0.6);
  return (s+mediumLight(p+o)+mediumLight(p-o))/3.0;
}
void addSpec(vec3 col,float a){ gSpecA+=a; gSpecC+=col*a; }
// The pool as a sphere of glass turning by uTurn (about y, then x): the pattern is carried by the
// surface, so it foreshortens toward the limb and slides; the outline stays the circle it was.
vec3 turn(vec3 P,vec2 t){
  float ca=cos(t.x),sa=sin(t.x),cb=cos(t.y),sb=sin(t.y);
  vec3 a=vec3(P.x*ca+P.z*sa,P.y,-P.x*sa+P.z*ca);
  return vec3(a.x,a.y*cb-a.z*sb,a.y*sb+a.z*cb);
}
vec3 turnInv(vec3 P,vec2 t){
  float ca=cos(-t.x),sa=sin(-t.x),cb=cos(-t.y),sb=sin(-t.y);
  vec3 a=vec3(P.x,P.y*cb-P.z*sb,P.y*sb+P.z*cb);
  return vec3(a.x*ca+a.z*sa,a.y,-a.x*sa+a.z*ca);
}
// The state cues. Every one acts inside the pool.
vec3 scene(vec2 p){
  gSpecA=0.0; gSpecC=vec3(0.0);
  float r=length(p);
  vec2 d=uAim-p; float f=exp(-dot(d,d)/0.42);
  gQoff=d*uGather*f;
  if(abs(uTurn.x)+abs(uTurn.y)>0.002){
    vec3 P=vec3(p,sqrt(max(0.36-dot(p,p),0.0)));
    gQoff+=turn(P,uTurn).xy-p;
  }
  vec3 c=blurred(p);
  // swell opened up: clear glass between the crests
  if(uMedium>0.5) c=max(c-0.1,0.0)/0.9*1.6;
  float inside=smoothstep(0.6,0.44,r);
  c*=max(0.0,1.0+uLight*(u_theme>0.5?-0.22:0.5)*dot(p,normalize(uAim+vec2(1e-4)))/0.62);
  if(uGlint>0.002){
    vec3 g=turnInv(vec3(0.0,0.2,0.5),uTurn);
    vec2 e=p-g.xy; float vis=smoothstep(0.02,0.25,g.z);
    addSpec(uSpecCol,uGlint*vis*inside*(0.5*exp(-dot(e,e)/0.03)+0.3*exp(-dot(e,e)/0.14)));
  }
  if(uSheen>0.002){
    float s=dot(p,vec2(0.857,-0.514))/0.62;
    float x=(s-uSheenPos)/0.3;
    float band=exp(-x*x)*inside*uSheen;
    vec3 irid=0.64+0.36*cos(6.2832*(s*0.7+vec3(0.0,0.33,0.67)));
    addSpec(mix(vec3(1.0),irid,0.5),band*0.6);
  }
  return c;
}
void main(){
  vec2 fc=gl_FragCoord.xy; vec3 acc=vec3(0.); float spA=0.0; vec3 spC=vec3(0.0);
  for(int i=0;i<2;i++)for(int j=0;j<2;j++){
    if(float(i)>=u_ss||float(j)>=u_ss) continue;
    vec2 o=(vec2(float(i),float(j))+0.5)/u_ss;
    vec2 q=(((fc-0.5+o)/u_res)*2.0-1.0)*uK;
    // the edge dissolves: a wide fade from the middle out, slightly uneven
    float ang=atan(q.y,q.x), rr=length(q)+.012*sin(ang*3.+u_time*.5)*sin(ang*2.-u_time*.4);
    vec3 sc=scene(q); float edge=smoothstep(.66,.36,rr);
    acc+=max(sc,0.0)*edge; spA+=gSpecA*edge; spC+=gSpecC*edge;
  }
  acc*=uGain/(u_ss*u_ss);
  if(u_theme<0.5){
    // dark: the light itself, in the Space's colour; stopped loses most of its channel spread
    vec3 col=1.0-exp(-mix(vec3(dot(acc,vec3(.333))),acc,uFringe/.3)*uHue);
    gl_FragColor=vec4(col,max(col.r,max(col.g,col.b)));
  }else{
    // light: light energy becomes ink density; where the web is dense the ink goes a shade deeper
    float lum=dot(acc,vec3(0.2126,0.7152,0.0722));
    float a=1.0-exp(-pow(lum,1.05)*2.4);
    vec3 chroma=acc/(lum+1e-3);
    vec3 ink=clamp(uInkC*(1.0-.28*smoothstep(.45,.98,a))+(chroma-1.0)*uFringe,0.0,1.0);
    gl_FragColor=vec4(ink*a,a);
  }
  { // glass highlights land on the finished orb: a pastel-white overlay in both themes
    float n=u_ss*u_ss; float A=min(spA/n,0.92); vec3 C=(spC/n)/max(spA/n,1e-4);
    gl_FragColor=vec4(gl_FragColor.rgb*(1.0-A)+C*A, gl_FragColor.a*(1.0-A)+A);
  }
}
`;
