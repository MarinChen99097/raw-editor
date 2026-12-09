// GLSL ES 3.00 shaders for the develop pipeline.
const VS_QUAD = `#version 300 es
precision highp float;
layout(location=0) in vec2 a_pos;      // -1..1
uniform mat3 u_view;                    // clip-space transform (display pass only; identity otherwise)
out vec2 v_uv;
void main(){
  v_uv = a_pos*0.5+0.5;
  vec3 p = u_view*vec3(a_pos,1.0);
  gl_Position = vec4(p.xy,0.0,1.0);
}`;

// Shared colour helpers
const GLSL_COMMON = `
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float cbrt1(float x){ return x < 0.0 ? -pow(-x, 1.0/3.0) : pow(x, 1.0/3.0); }
vec3 lin2oklab(vec3 c){
  float l = 0.4122214708*c.r + 0.5363325363*c.g + 0.0514459929*c.b;
  float m = 0.2119034982*c.r + 0.6806995451*c.g + 0.1073969566*c.b;
  float s = 0.0883024619*c.r + 0.2817188376*c.g + 0.6299787005*c.b;
  l = cbrt1(l); m = cbrt1(m); s = cbrt1(s);
  return vec3(0.2104542553*l + 0.7936177850*m - 0.0040720468*s,
              1.9779984951*l - 2.4285922050*m + 0.4505937099*s,
              0.0259040371*l + 0.7827717662*m - 0.8086757660*s);
}
vec3 oklab2lin(vec3 c){
  float l_ = c.x + 0.3963377774*c.y + 0.2158037573*c.z;
  float m_ = c.x - 0.1055613458*c.y - 0.0638541728*c.z;
  float s_ = c.x - 0.0894841775*c.y - 1.2914855480*c.z;
  float l = l_*l_*l_, m = m_*m_*m_, s = s_*s_*s_;
  return vec3( 4.0767416621*l - 3.3077115913*m + 0.2309699292*s,
              -1.2684380046*l + 2.6097574011*m - 0.3413193965*s,
              -0.0041960863*l - 0.7034186147*m + 1.7076147010*s);
}
float enc(float x){ return pow(max(x,0.0), 1.0/2.2); }   // perceptual encode
float dec(float x){ return pow(max(x,0.0), 2.2); }
vec3 srgbOETF(vec3 c){
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c*12.92, hi = 1.055*pow(c, vec3(1.0/2.4)) - 0.055;
  return mix(lo, hi, step(0.0031308, c));
}
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*0.1031); p3 += dot(p3, p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
`;

// Pass A: perceptual luminance of the (downsampled) source for the clarity blur.
const FS_LUM = `#version 300 es
precision highp float; precision highp usampler2D;
uniform usampler2D u_src; uniform vec2 u_srcSize;
in vec2 v_uv; out vec4 o;
${GLSL_COMMON}
void main(){
  // box-average a few source texels per output texel for smoother downsampling
  vec2 p = v_uv*u_srcSize; ivec2 sz = ivec2(u_srcSize);
  vec3 acc = vec3(0.0);
  for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){
    ivec2 q = clamp(ivec2(p)+ivec2(i,j)*2, ivec2(0), sz-1);
    acc += vec3(texelFetch(u_src,q,0).rgb)/65535.0;
  }
  acc/=9.0;
  o = vec4(enc(dot(acc,LUMA)),0.0,0.0,1.0);
}`;

// Pass B: separable gaussian blur (RGBA8, R channel used).
const FS_BLUR = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform vec2 u_dir; // dir in texel units
in vec2 v_uv; out vec4 o;
void main(){
  float w[9]; w[0]=0.1964825502; w[1]=0.2969069646; w[2]=0.0944703979; w[3]=0.0103813624; w[4]=0.0;w[5]=0.0;w[6]=0.0;w[7]=0.0;w[8]=0.0;
  vec3 acc = texture(u_tex, v_uv).rgb*w[0];
  for(int i=1;i<4;i++){
    vec2 off = u_dir*float(i)*1.5;
    acc += texture(u_tex, v_uv+off).rgb*w[i];
    acc += texture(u_tex, v_uv-off).rgb*w[i];
  }
  o = vec4(acc,1.0);
}`;

// D-Lighting base (local tone mapping, like Nikon's Active D-Lighting): a fast guided filter (He et al.) on log2 luminance at
// low resolution, at two scales. The main pass evaluates base = a*I + b with each pixel's own luminance I (a, b sampled
// bilinearly), so the base follows edges at full resolution: no halos along hair / sky, smooth inside faces and walls.
// Pass L1: mean log2 luminance of the source (4x4 samples per texel), offset by u_off so the squares keep half-float precision.
const FS_LLUM = `#version 300 es
precision highp float; precision highp usampler2D;
uniform usampler2D u_src; uniform vec2 u_srcSize, u_outSize; uniform float u_off;
out vec4 o;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
void main(){
  vec2 fp = u_srcSize/u_outSize, p0 = floor(gl_FragCoord.xy)*fp; ivec2 sz = ivec2(u_srcSize);
  float acc = 0.0;
  for(int j=0;j<4;j++) for(int i=0;i<4;i++){
    ivec2 q = clamp(ivec2(p0 + (vec2(i,j)+0.5)*fp*0.25), ivec2(0), sz-1);
    acc += log2(max(dot(vec3(texelFetch(u_src,q,0).rgb)/65535.0, LUMA), 1e-6));
  }
  float I = acc/16.0 + u_off;
  o = vec4(I, I*I, I, I*I);
}`;
// Pass L2: separable box filter, radius u_rad.x for .xy and u_rad.y for .zw (texels, edges replicated)
const FS_LBOX = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform vec2 u_dir; uniform ivec2 u_rad;
out vec4 o;
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy), sz = textureSize(u_tex, 0), d = ivec2(u_dir); int R = max(u_rad.x, u_rad.y);
  vec2 s1 = vec2(0.0), s2 = vec2(0.0); float n1 = 0.0, n2 = 0.0;
  for(int k=-64;k<=64;k++){
    if(k < -R || k > R) continue;
    vec4 v = texelFetch(u_tex, clamp(p + d*k, ivec2(0), sz-1), 0);
    if(abs(k) <= u_rad.x){ s1 += v.xy; n1 += 1.0; }
    if(abs(k) <= u_rad.y){ s2 += v.zw; n2 += 1.0; }
  }
  o = vec4(s1/n1, s2/n2);
}`;
// Pass L3: guided filter coefficients a = var/(var+eps), b = mean - a*mean for both scales
const FS_LCOEF = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform float u_eps;
out vec4 o;
void main(){
  vec4 m = texelFetch(u_tex, ivec2(gl_FragCoord.xy), 0);
  float v1 = max(m.y - m.x*m.x, 0.0), v2 = max(m.w - m.z*m.z, 0.0), a1 = v1/(v1 + u_eps), a2 = v2/(v2 + u_eps);
  o = vec4(a1, m.x - a1*m.x, a2, m.z - a2*m.z);
}`;

// Glow (Lightroom 2026's Glow plus mist filters). Light above a threshold (all of it for mist filters) is taken from the source
// in scene-linear terms (exposure and white balance applied), blurred at low resolution and composited before exposure and the
// tone map, the way scattered light is part of the recorded exposure: bright glows roll off in the shoulder instead of clipping.
// Pass G1: bright pass, 4x4 samples per texel, each weighted by a soft threshold before averaging (so a small light still glows)
const FS_GBRIGHT = `#version 300 es
precision highp float; precision highp usampler2D;
uniform usampler2D u_src; uniform vec2 u_srcSize, u_outSize; uniform vec3 u_gain; uniform vec2 u_thr; // threshold, knee
out vec4 o;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
void main(){
  vec2 fp = u_srcSize/u_outSize, p0 = floor(gl_FragCoord.xy)*fp; ivec2 sz = ivec2(u_srcSize);
  vec3 acc = vec3(0.0);
  for(int j=0;j<4;j++) for(int i=0;i<4;i++){
    ivec2 q = clamp(ivec2(p0 + (vec2(i,j)+0.5)*fp*0.25), ivec2(0), sz-1);
    vec3 c = vec3(texelFetch(u_src,q,0).rgb)/65535.0*u_gain; float L = dot(c, LUMA);
    acc += min(c, vec3(32.0))*smoothstep(u_thr.x*(1.0-u_thr.y), u_thr.x*(1.0+u_thr.y), L);
  }
  o = vec4(acc/16.0, 0.0);
}`;
// Pass G2: 2x downsample, 4 bilinear taps (a 4x4 footprint)
const FS_GDOWN = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform vec2 u_texel; in vec2 v_uv; out vec4 o;
void main(){ o = 0.25*(texture(u_tex, v_uv+u_texel*vec2(-1.0,-1.0)) + texture(u_tex, v_uv+u_texel*vec2(1.0,-1.0)) + texture(u_tex, v_uv+u_texel*vec2(-1.0,1.0)) + texture(u_tex, v_uv+u_texel*vec2(1.0,1.0))); }`;
// Pass G3: progressive upsampling: tent-filtered coarser result plus this level's own light (per-channel weights u_k from the
// style's point-spread function, see glowLevelWeights in gl.js; u_kl scales the coarsest level on the first step)
const FS_GUP = `#version 300 es
precision highp float;
uniform sampler2D u_low, u_cur; uniform vec2 u_texel; uniform vec4 u_k, u_kl; in vec2 v_uv; out vec4 o;
void main(){
  vec2 t = u_texel;
  vec4 a = texture(u_low, v_uv)*4.0
    + (texture(u_low, v_uv+vec2(t.x,0.0)) + texture(u_low, v_uv-vec2(t.x,0.0)) + texture(u_low, v_uv+vec2(0.0,t.y)) + texture(u_low, v_uv-vec2(0.0,t.y)))*2.0
    + texture(u_low, v_uv+t) + texture(u_low, v_uv-t) + texture(u_low, v_uv+vec2(t.x,-t.y)) + texture(u_low, v_uv+vec2(-t.x,t.y));
  o = a/16.0*u_kl + texture(u_cur, v_uv)*u_k;
}`;
// Pass G4: directional blur (motion / streak), 7 taps along u_step; passes with growing steps build a long, smooth line
const FS_GDIR = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform vec2 u_step; in vec2 v_uv; out vec4 o;
void main(){
  vec4 a = texture(u_tex, v_uv)*0.28;
  a += (texture(u_tex, v_uv+u_step) + texture(u_tex, v_uv-u_step))*0.2;
  a += (texture(u_tex, v_uv+u_step*2.0) + texture(u_tex, v_uv-u_step*2.0))*0.1;
  a += (texture(u_tex, v_uv+u_step*3.0) + texture(u_tex, v_uv-u_step*3.0))*0.06;
  o = a;
}`;

// Pass C: the develop pipeline. Output pixel -> full-image pixel via u_m (mat3), then lens correction to the source.
const FS_MAIN = `#version 300 es
precision highp float; precision highp int; precision highp usampler2D;
uniform usampler2D u_src;       // linear RGB16 (tile or whole preview)
uniform vec2  u_srcSize;        // size of u_src texture (texels)
uniform vec2  u_srcOrigin;      // origin of u_src within the full image (export tiles)
uniform vec2  u_fullSize;       // full image size in pixels
uniform sampler2D u_blur;       // blurred perceptual luminance of full image
uniform sampler2D u_lbase;      // D-Lighting: guided filter coefficients (a, b) at two scales
uniform vec4  u_dl;             // D-Lighting: strength (0 = off), highlight share, log offset of the base, pivot (EV over 0.18)
uniform sampler2D u_curve;      // 256x1 RGBA16F: r=RGB curve, g/b/a = R/G/B curves
uniform sampler2D u_brush;      // brush masks, one per channel (normalised full-image coords)
uniform highp sampler3D u_lut;  // film emulation 3D LUT, display-referred sRGB in and out
uniform highp sampler3D u_camLut; // this photo's camera colour (fitted to its embedded JPEG), sRGB in and out
uniform float u_camLutAmt, u_camLutN;
uniform float u_lutAmt, u_lutN;  // strength 0..1, LUT size per axis
uniform mat3  u_calib;          // camera calibration: primaries hue/saturation in linear RGB (white preserving)
uniform float u_shadowTint;     // calibration shadow tint: -1 green .. +1 magenta
uniform vec3  u_gradeG;         // colour grading, global wheel (oklab dL, a, b)
uniform float u_gradeBlend;     // colour grading blending 0..1 (0.5 = default overlap)
uniform vec2  u_vig2;           // vignette roundness (-1..1), highlight priority (0..1)
uniform float u_grainRough;     // grain roughness 0..1
uniform float u_sharpMask;      // sharpening edge mask 0..1
uniform int   u_clipWarn;       // show clipped highlights (red) and shadows (blue)
uniform int   u_baseTone;       // 1: scene-referred RAW base tone map (LightCraft 'Color' rendering), 0: linear
uniform vec2  u_outSize;
uniform mat3  u_m;              // out pixel -> full-image pixel (lens-corrected space)
uniform float u_exposure;       // linear multiplier
uniform vec3  u_wb;
uniform float u_contrast, u_highlights, u_shadows, u_whites, u_blacks;
uniform float u_vibrance, u_saturation;
uniform vec3  u_hsl[8];         // hue shift, sat, lum per band (-1..1)
uniform float u_bw; uniform float u_bwmix[8];
uniform vec3  u_gradeS, u_gradeM, u_gradeH; // oklab (dL, a, b) offsets
uniform float u_gradeBalance;
uniform float u_clarity, u_dehaze, u_texture;
uniform vec2  u_sharpen;        // amount, radius(px)
uniform vec2  u_nr;             // luminance, colour (0..1)
uniform vec3  u_vignette;       // amount, midpoint, feather
uniform vec2  u_grain;          // amount, size
uniform float u_fade;           // matte/fade blacks
uniform float u_seed;
uniform int   u_srcScale;       // 1 = source pixels equal full-image pixels; 2 = source is half of full
// lens correction: 32 knots over normalised radius 0..1.3 (half-diagonal = 1)
//   x = source/dest radius ratio (green, autoscale folded in), y = vignetting gain at that *source* radius,
//   z = red ratio relative to green, w = blue ratio relative to green
uniform int   u_lensOn;
uniform vec4  u_lens[32];
uniform float u_defringe;
// local adjustments
uniform int   u_nMasks;
uniform vec4  u_mG1[8];         // linear: p0.xy p1.xy | radial: centre.xy, rx, ry   (units: full px / long edge)
uniform vec4  u_mG2[8];         // x angle(rad) or brush channel, y feather, z invert, w type (0 linear, 1 radial, 2 brush)
uniform vec4  u_mA[8];          // exposure(EV), contrast, highlights, shadows
uniform vec4  u_mB[8];          // whites, blacks, temp, tint
uniform vec4  u_mC[8];          // saturation, clarity, dehaze, texture
uniform vec4  u_mD[8];          // sharpen, luminance range low, high, opacity
uniform vec4  u_mE[8];          // colour range: picked oklab a, b, L and radius (radius <= 0: off)
uniform vec4  u_mF[8];          // hue shift, noise reduction, colour overlay a, b (oklab, already scaled)
uniform float u_mGlow[8];       // glow amount per mask
uniform sampler2D u_glow;       // glow light (scene-linear, blurred), see FS_GBRIGHT..FS_GDIR
uniform vec4  u_glowA;          // glow amount, style id (GLOW_STYLES in app.js), warmth -1..1, threshold
uniform int   u_anyCR;          // any mask uses a colour range
uniform vec4  u_pcA[4];         // point colour: picked oklab L, a, b and radius
uniform vec4  u_pcB[4];         // point colour: hue shift, saturation, luminance (-1..1)
uniform int   u_nPC;
uniform int   u_showMask;       // index of mask to tint red, -1 = none
uniform int   u_maskA;          // index of the mask whose weight is written to alpha (vectorscope), -1 = none
uniform int   u_maskDetail;     // 1 if any mask changes sharpening/texture (needs the mask before the detail pass)
uniform int   u_outMode;        // 0 = 8-bit (dithered), 1 = high byte of 16-bit, 2 = low byte of 16-bit
in vec2 v_uv; out vec4 o;
${GLSL_COMMON}

vec3 fetchSrc(ivec2 q){
  q = clamp(q, ivec2(0), ivec2(u_srcSize)-1);
  return vec3(texelFetch(u_src,q,0).rgb)*(1.0/65535.0);
}
vec3 sampleSrc(vec2 p){ // bilinear in source texel space
  p -= 0.5; vec2 f = fract(p); ivec2 q = ivec2(floor(p));
  vec3 a = fetchSrc(q), b = fetchSrc(q+ivec2(1,0)), c = fetchSrc(q+ivec2(0,1)), d = fetchSrc(q+ivec2(1,1));
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y);
}
vec2 toLocal(vec2 fullPx){ return (fullPx - u_srcOrigin)/float(u_srcScale); }
vec4 lensAt(float rho){
  float x = clamp(rho/1.3, 0.0, 1.0)*31.0; int i = min(int(floor(x)), 30);
  return mix(u_lens[i], u_lens[i+1], x - float(i));
}
float maskPos(int i, vec2 fullPx){
  vec4 g1 = u_mG1[i], g2 = u_mG2[i];
  vec2 p = fullPx / max(u_fullSize.x, u_fullSize.y);
  int t = int(g2.w + 0.5); float w;
  if(t == 0){
    vec2 d = g1.zw - g1.xy; float s = dot(p - g1.xy, d)/max(dot(d,d), 1e-10);
    w = 1.0 - smoothstep(0.0, 1.0, s);
  } else if(t == 1){
    vec2 q = p - g1.xy; float ca = cos(g2.x), sa = sin(g2.x);
    vec2 r = vec2(ca*q.x + sa*q.y, -sa*q.x + ca*q.y) / max(g1.zw, vec2(1e-5));
    float f = clamp(g2.y, 0.002, 1.0);
    w = 1.0 - smoothstep(1.0 - f, 1.0, length(r));
  } else {
    vec4 b = texture(u_brush, fullPx/u_fullSize); int ch = int(g2.x + 0.5);
    w = ch == 0 ? b.r : ch == 1 ? b.g : ch == 2 ? b.b : b.a;
  }
  if(g2.z > 0.5) w = 1.0 - w;
  return w * u_mD[i].w;
}
float rangeW(int i, float Y){ vec4 d = u_mD[i]; return smoothstep(d.y - 0.1, d.y, Y) * (1.0 - smoothstep(d.z, d.z + 0.1, Y)); }
// Band weights in OkLCh hue (degrees). red, orange, yellow, green, aqua, blue, purple, magenta
const float HUES[8] = float[8](29.0, 60.0, 100.0, 142.0, 195.0, 264.0, 300.0, 340.0);
float bandW(float h, int i){
  float c = HUES[i];
  float prev = HUES[(i+7)%8], next = HUES[(i+1)%8];
  float dPrev = mod(c - prev + 360.0, 360.0), dNext = mod(next - c + 360.0, 360.0);
  float d = mod(h - c + 540.0, 360.0) - 180.0;       // signed distance
  float span = d < 0.0 ? dPrev : dNext;
  float t = clamp(abs(d)/span, 0.0, 1.0);
  return 0.5 + 0.5*cos(t*3.14159265);                 // raised cosine, partitions unity
}
// Bring a colour whose brightest channel is over 1 back into range. Saturated colours first give up part of their brightness
// with the channel ratios kept (a sunlit yellow wall or pink skin stays coloured, as camera JPEGs keep it), and only the rest
// is desaturated toward grey g. Neutral highlights are not darkened (sat ~ 0), they still go to white.
vec3 gamutHi(vec3 c, float g){
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  float k = pow(mx, -0.7*clamp((mx - mn)/mx, 0.0, 1.0));
  c *= k; g *= k; mx *= k;
  if(mx > 1.0){ float t = clamp((mx - 1.0)/max(mx - g, 1e-6), 0.0, 1.0); c += (vec3(g) - c)*t; }
  return c;
}
float invSmooth(float x){ return 0.5 - sin(asin(1.0 - 2.0*clamp(x,0.0,1.0))/3.0); }
// Mist filter: fraction of the light deflected for glow amount ga (x100 = 25 / 50 / 75 / 100 -> filter grade 1/8, 1/4, 1/2, 1, one
// grade per 25; 10 / 20 / 35 / 55 / 75 % at grades 1/8 ... 2, after spektrafilm's grade table; linear below 1/8), times the family's
// deflection gain and the share leaving the sharp core (white 1.05 x 0.72, black 0.75 x 0.60): white 7.6 / 15 / 26 / 42 %,
// black 4.5 / 9 / 16 / 25 % actually spread.
float mistFraction(float ga, int st){
  float a = ga*100.0, x = clamp((a - 25.0)/25.0, 0.0, 4.0);
  float ps = a < 25.0 ? 0.1*a/25.0 : x < 1.0 ? mix(0.10, 0.20, x) : x < 2.0 ? mix(0.20, 0.35, x - 1.0) : x < 3.0 ? mix(0.35, 0.55, x - 2.0) : mix(0.55, 0.75, x - 3.0);
  return ps*(st == 0 ? 0.756 : 0.45);
}

void main(){
  vec2 outPx = v_uv*u_outSize;
  vec3 fullH = u_m*vec3(outPx,1.0); vec2 fullPx = fullH.xy/fullH.z;       // lens-corrected full-image coords (masks live here)

  // --- local adjustment masks: positional weights ---
  float lSharp = 0.0, lTex = 0.0, lNR = 0.0;
  if(u_maskDetail == 1){
    for(int i=0;i<8;i++){ if(i >= u_nMasks) break; float w = maskPos(i, fullPx); lSharp += w*u_mD[i].x; lTex += w*u_mC[i].w; lNR += w*u_mF[i].y; }
  }

  // --- lens correction: distortion + lateral CA (dest -> source mapping) ---
  vec2 ctr = u_fullSize*0.5; float Rn = length(ctr);
  vec2 srcG = fullPx; float vgain = 1.0; vec4 Lt = vec4(1.0);
  if(u_lensOn == 1){
    vec2 q = fullPx - ctr; Lt = lensAt(length(q)/Rn);
    srcG = ctr + q*Lt.x;
    vgain = lensAt(length(srcG - ctr)/Rn).y;
  }
  vec2 lp = toLocal(srcG);
  vec3 c = sampleSrc(lp);
  if(u_lensOn == 1 && abs(Lt.z - 1.0) + abs(Lt.w - 1.0) > 1e-7){
    vec2 q = fullPx - ctr;
    c.r = sampleSrc(toLocal(ctr + q*Lt.x*Lt.z)).r;
    c.b = sampleSrc(toLocal(ctr + q*Lt.x*Lt.w)).b;
  }
  ivec2 ci = ivec2(floor(lp));

  // --- noise reduction (bilateral on linear RGB) ---
  float nrAmt = u_nr.x + lNR;
  if(nrAmt > 0.001){
    float Lc = dot(c,LUMA); float sig = 0.02 + min(nrAmt, 1.5)*0.25; vec3 acc=vec3(0.0); float ws=0.0;
    for(int j=-2;j<=2;j++) for(int i=-2;i<=2;i++){
      vec3 s = fetchSrc(ci+ivec2(i,j)); float Ls = dot(s,LUMA);
      float dl = (Ls-Lc)/(Lc+0.004); float w = exp(-(dl*dl)/(2.0*sig*sig)) * exp(-float(i*i+j*j)/6.0);
      acc += s*w; ws += w;
    }
    c = acc/ws;
  }
  // --- sharpen / texture (unsharp mask on linear luminance, pre-tone) ---
  float shAmt = max(u_sharpen.x + lSharp, 0.0), txAmt = u_texture + lTex;
  if(shAmt > 0.001 || abs(txAmt) > 0.001){
    int r = int(max(1.0, round(u_sharpen.y)));
    float Lc = dot(c,LUMA);
    float La = (dot(fetchSrc(ci+ivec2(r,0)),LUMA)+dot(fetchSrc(ci-ivec2(r,0)),LUMA)+dot(fetchSrc(ci+ivec2(0,r)),LUMA)+dot(fetchSrc(ci-ivec2(0,r)),LUMA))*0.25;
    float Lt2 = (dot(fetchSrc(ci+ivec2(3,0)),LUMA)+dot(fetchSrc(ci-ivec2(3,0)),LUMA)+dot(fetchSrc(ci+ivec2(0,3)),LUMA)+dot(fetchSrc(ci-ivec2(0,3)),LUMA)
               +dot(fetchSrc(ci+ivec2(2,2)),LUMA)+dot(fetchSrc(ci-ivec2(2,2)),LUMA)+dot(fetchSrc(ci+ivec2(2,-2)),LUMA)+dot(fetchSrc(ci-ivec2(2,-2)),LUMA))*0.125;
    float km = 1.0; // sharpening mask: only edges get sharpened (smooth areas such as skin and sky are left alone)
    if(u_sharpMask > 0.001){ float ed = abs(enc(Lc) - enc(La))*2.0 + abs(enc(Lc) - enc(Lt2)); km = smoothstep(u_sharpMask*0.05, u_sharpMask*0.05 + 0.02, ed); }
    float hp = (Lc-La)*shAmt*1.5*km + (Lc-Lt2)*txAmt*1.2;
    float m = smoothstep(0.0, 0.01, abs(Lc-La)+abs(Lc-Lt2));
    c *= 1.0 + hp*m/max(Lc,0.002);
  }
  // edge strength for purple-fringe removal
  float fringeEdge = 0.0;
  if(u_defringe > 0.001){
    float a0 = enc(dot(fetchSrc(ci+ivec2(2,0)),LUMA)), a1 = enc(dot(fetchSrc(ci-ivec2(2,0)),LUMA));
    float a2 = enc(dot(fetchSrc(ci+ivec2(0,2)),LUMA)), a3 = enc(dot(fetchSrc(ci-ivec2(0,2)),LUMA));
    fringeEdge = smoothstep(0.04, 0.2, max(abs(a0-a1), abs(a2-a3)));
  }

  // --- lens vignetting correction ---
  c *= vgain;

  // --- local adjustments: luminance range + accumulate ---
  float Y0 = enc(dot(c*u_exposure*u_wb, LUMA));
  float lGlow=0.0, lExp=0.0, lCon=0.0, lHi=0.0, lSh=0.0, lWh=0.0, lBl=0.0, lTemp=0.0, lTint=0.0, lSat=0.0, lCla=0.0, lDeh=0.0, lHue=0.0, lColA=0.0, lColB=0.0, wShow=0.0;
  vec3 lab0 = vec3(0.0); if(u_anyCR == 1) lab0 = lin2oklab(max(c*u_exposure*u_wb, 0.0));
  for(int i=0;i<8;i++){
    if(i >= u_nMasks) break;
    float w = maskPos(i, fullPx)*rangeW(i, Y0);
    if(u_mE[i].w > 0.0){ vec3 dd = lab0 - vec3(u_mE[i].z, u_mE[i].x, u_mE[i].y); float dist = length(vec3(dd.x*0.55, dd.y, dd.z)); w *= 1.0 - smoothstep(u_mE[i].w*0.55, u_mE[i].w, dist); }
    if(i == u_showMask || i == u_maskA) wShow = w;
    lExp += w*u_mA[i].x; lCon += w*u_mA[i].y; lHi += w*u_mA[i].z; lSh += w*u_mA[i].w;
    lWh += w*u_mB[i].x; lBl += w*u_mB[i].y; lTemp += w*u_mB[i].z; lTint += w*u_mB[i].w;
    lSat += w*u_mC[i].x; lCla += w*u_mC[i].y; lDeh += w*u_mC[i].z; lHue += w*u_mF[i].x; lColA += w*u_mF[i].z; lColB += w*u_mF[i].w; lGlow += w*u_mGlow[i];
  }
  vec3 lwb = max(vec3(1.0 + 0.45*lTemp, 1.0 - 0.25*lTint, 1.0 - 0.45*lTemp), vec3(0.05)); lwb /= dot(lwb, LUMA);
  float lMul = exp2(lExp);

  // --- glow: scattered light, added in the units of the glow texture (source x exposure x white balance, before the lens
  // vignetting gain), so this pixel is compared like for like; the scattered light then gets vignetting correction, exposure,
  // local adjustments, D-Lighting, calibration and dehaze like the rest of the recorded light. Scattering moves light: each
  // style adds (blurred light - this pixel's own light that scatters), so a large evenly bright area (a white dress) keeps its
  // level and the glow shows where brightness changes. ---
  float ga = u_glowA.x + lGlow;
  if(ga > 0.001){
    vec3 ew = max(u_exposure*u_wb, vec3(1e-6)), cs = c/max(vgain, 1e-4)*ew;
    vec3 g = texture(u_glow, srcG/u_fullSize).rgb, hl = min(cs, vec3(32.0))*smoothstep(u_glowA.w*0.5, u_glowA.w*1.5, dot(cs, LUMA)), d = g - hl;
    float wm = u_glowA.z; int st = int(u_glowA.y + 0.5);
    vec3 tint = max(vec3(1.0 + 0.35*wm, 1.0, 1.0 - 0.35*wm), vec3(0.0)); tint /= dot(tint, LUMA);
    vec3 add;
    if(st <= 1) add = d*mistFraction(ga, st);                                  // mist filters (warm rim: per-channel pyramid weights)
    else if(st == 6){
      // Lightroom-style diffusion (Orton): a blurred, a little brighter and more saturated copy blended in - dreamy, colour-rich;
      // the saturation boost is floored at 0 (a saturated light would otherwise go negative in its weak channels)
      float gl = dot(g, LUMA); vec3 gs = max(vec3(gl) + (g - vec3(gl))*(1.0 + 0.6*min(ga, 1.0)), vec3(0.0));
      add = (gs*1.25*tint - hl)*clamp(ga*0.5, 0.0, 0.8);
    }
    else if(st == 2) add = mix(vec3(dot(d, LUMA)), d, 0.6)*tint*ga*0.45;      // bloom: wider spill, less saturated
    else if(st == 3){
      // halation: light reflected off the film base is extra exposure of the red layer (a little the green, not the blue) around
      // bright sources - added where the surroundings are brighter than the pixel, never taken from the source itself (taking it
      // turned bright details cyan and dark ones orange); Warmth moves the green share from orange (0.3) to deep red (0)
      float h = clamp(ga*0.6, 0.0, 1.0), cg = mix(0.3, 0.0, wm*0.5 + 0.5);
      add = vec3(h*max(d.r, 0.0), h*cg*max(d.g, 0.0), 0.0);
    }
    else add = max(d, vec3(0.0))*tint*ga*0.8;                                 // motion / streak: light drawn out of the sources
    c += add/ew*vgain;
  }
  // --- D-Lighting: local exposure from the edge-aware base (dark surroundings lifted, bright ones held back) ---
  float dlGain = 1.0;
  if(u_dl.x > 0.001){
    float Ip = log2(max(dot(c, LUMA)/max(vgain, 1e-4), 1e-6)) + u_dl.z;
    vec4 ab = texture(u_lbase, srcG/u_fullSize);
    float bse = 0.5*((ab.x*Ip + ab.y) + (ab.z*Ip + ab.w)) - u_dl.z + log2(max(vgain*u_exposure*dot(u_wb, LUMA)*lMul, 1e-6)) - log2(0.18) - u_dl.w;
    float d = -bse*(bse < 0.0 ? u_dl.x : u_dl.x*u_dl.y);
    dlGain = exp2(clamp(d, -1.5, 2.5)*smoothstep(-9.0, -6.0, bse));
  }
  // --- exposure & white balance ---
  c *= u_exposure * u_wb * lMul * lwb * dlGain;
  // --- camera calibration (primaries) + shadow tint ---
  c = max(u_calib * c, 0.0);
  if(abs(u_shadowTint) > 0.001){ float Ls = dot(c, LUMA); c.g *= 1.0 - u_shadowTint*0.3*(1.0 - smoothstep(0.0, 0.18, Ls)); }

  // --- dehaze (simple atmospheric model) ---
  float dehaze = clamp(u_dehaze + lDeh, -1.0, 1.0);
  if(abs(dehaze) > 0.001){
    float A = 0.8;
    if(dehaze > 0.0){
      // remove a veil from luminance with a soft toe (L^2(1+v)/(L+v)): no per-channel clipping, so dark areas don't turn into
      // saturated blue/black blotches; then restore some of the colour a haze washes out
      float t = 1.0 - dehaze*0.45; float v = A*(1.0-t)/t;
      float L = max(dot(c, LUMA), 1e-6); float Ln = L*L*(1.0+v)/(L+v);
      c *= Ln/L; c = mix(vec3(Ln), c, 1.0 + 0.4*dehaze);
    }
    else { float k = -dehaze*0.5; c = c*(1.0-k) + A*k; }
    c = max(c, 0.0);
  }

  // --- base tone map for RAW (from LightCraft, MIT): extended Reinhard on luminance, white point 2.9 EV over middle grey,
  // ratio preserving, then highlight desaturation above 1. Gives a soft film-like shoulder instead of hard clipping. ---
  if(u_baseTone == 1){
    float Yb = dot(c, LUMA);
    if(Yb > 1e-9){
      const float wl = 1.3435669; // 0.18 * 2^2.9
      float y = 0.18*exp2(log2(Yb/0.18)*1.12)*(1.0 + 0.18/wl); // slope 1.12 around middle grey (LightCraft contrast +22), a little Adobe-Color-like punch
      float o = min(y*(1.0 + y/(wl*wl))/(1.0 + y), 1.0);
      c *= o/Yb;
      float mx = max(c.r, max(c.g, c.b));
      if(mx > 1.0) c = gamutHi(c, o);
    } else c = vec3(0.0);
  }
  // --- tone (perceptual luminance domain, ratio preserving) ---
  float L = max(dot(c,LUMA), 1e-6);
  float Lp = enc(L);
  float clarity = u_clarity + lCla;
  if(abs(clarity) > 0.001){
    float bl = texture(u_blur, srcG/u_fullSize).r;
    bl *= enc(u_exposure*dot(u_wb,LUMA)*lMul*vgain);
    float mid = 1.0 - abs(2.0*clamp(Lp,0.0,1.0)-1.0);
    Lp += clarity * (Lp - bl) * (0.35 + 0.65*mid) * 1.2;
  }
  {
    float hi = u_highlights + lHi, sh = u_shadows + lSh, wh = u_whites + lWh, bk = u_blacks + lBl;
    float x = clamp(Lp, 0.0, 1.5);
    float wH = smoothstep(0.3, 0.95, x);
    float wS = 1.0 - smoothstep(0.0, 0.6, x);
    float wW = smoothstep(0.15, 1.0, x);
    float wB = 1.0 - smoothstep(0.0, 0.35, x);
    float d = 0.0;
    d += hi * wH * (hi > 0.0 ? 0.25 : 0.40) * (1.2 - 0.5*x);
    d += sh * wS * (sh > 0.0 ? 0.35 : 0.30) * sqrt(x+0.02);
    d += wh * wW * 0.30 * x;
    d += bk * wB * 0.22 * (1.0 - x);
    Lp = max(Lp + d, 0.0);
  }
  float contrast = clamp(u_contrast + lCon, -1.0, 1.0);
  if(abs(contrast) > 0.001){
    float x = clamp(Lp,0.0,1.0); float over = Lp - x;
    float y = contrast > 0.0 ? mix(x, x*x*(3.0-2.0*x), contrast*0.9) : mix(x, invSmooth(x), -contrast*0.9);
    Lp = y + over;
  }
  if(u_fade > 0.001){ Lp = Lp*(1.0-u_fade*0.25) + u_fade*0.25*(1.0 - pow(1.0-clamp(Lp,0.0,1.0), 2.0))*0.6 + u_fade*0.08; }
  Lp = texture(u_curve, vec2(clamp(Lp,0.0,1.0)*(255.0/256.0)+0.5/256.0, 0.5)).r + max(Lp-1.0,0.0);
  float ratio = dec(Lp)/L;
  c *= ratio;
  {
    float mx = max(c.r, max(c.g, c.b));
    if(mx > 1.0) c = gamutHi(c, min(dot(c,LUMA), 1.0));
  }

  // --- colour (OkLab/OkLCh) ---
  vec3 lab = lin2oklab(max(c,0.0));
  float C = length(lab.yz);
  float h = degrees(atan(lab.z, lab.y)); if(h < 0.0) h += 360.0;
  float Cs = smoothstep(0.0, 0.06, C);
  float Ln = lab.x;
  if(fringeEdge > 0.0){
    float pw = smoothstep(255.0, 280.0, h) * (1.0 - smoothstep(335.0, 355.0, h));
    C *= 1.0 - clamp(u_defringe*pw*fringeEdge, 0.0, 1.0);
  }
  {
    float dh = 0.0, ds = 0.0, dl = 0.0;
    for(int i=0;i<8;i++){ float w = bandW(h,i); dh += w*u_hsl[i].x; ds += w*u_hsl[i].y; dl += w*u_hsl[i].z; }
    h += dh*45.0 + lHue*30.0;
    for(int i=0;i<4;i++){ // point colour: shift colours close to a picked one
      if(i >= u_nPC) break; vec4 A = u_pcA[i]; vec3 B = u_pcB[i].xyz;
      vec3 dd = vec3(Ln - A.x, C*cos(radians(h)) - A.y, C*sin(radians(h)) - A.z);
      float wpc = 1.0 - smoothstep(A.w*0.5, A.w, length(vec3(dd.x*0.5, dd.y, dd.z)));
      h += wpc*B.x*30.0; C *= max(0.0, 1.0 + wpc*B.y); Ln += wpc*B.z*0.15*Cs;
    }
    C *= max(0.0, 1.0 + ds);
    Ln += dl*0.18*Cs;
  }
  if(abs(u_vibrance) > 0.001){
    float skin = 1.0 - 0.6*smoothstep(15.0, 35.0, h)*(1.0-smoothstep(60.0, 85.0, h));
    float low = 1.0 - smoothstep(0.0, 0.22, C);
    C *= 1.0 + u_vibrance*(0.35 + 0.9*low)*(u_vibrance>0.0?skin:1.0);
  }
  C *= max(0.0, 1.0 + u_saturation + lSat);
  if(u_bw > 0.5){
    float dl = 0.0; for(int i=0;i<8;i++) dl += bandW(h,i)*u_bwmix[i];
    Ln += dl*0.25*Cs; C = 0.0;
  }
  lab = vec3(Ln, C*cos(radians(h)), C*sin(radians(h)));
  {
    float x = clamp(Ln, 0.0, 1.0);
    float b = u_gradeBalance*0.25;
    float sp = 0.5 + u_gradeBlend;           // blending widens/narrows the overlap; 1.0 at the default 50
    float eS = 0.55 + b, cS = eS*0.5, hS = eS*0.5*sp;
    float wS = 1.0 - smoothstep(cS - hS, cS + hS, x);
    float sH = 0.45 + b, cH = (sH + 1.0)*0.5, hH = (1.0 - sH)*0.5*sp;
    float wH = smoothstep(cH - hH, cH + hH, x);
    float wM = max(0.0, 1.0 - wS - wH);
    lab += wS*u_gradeS + wM*u_gradeM + wH*u_gradeH + u_gradeG;
    lab.yz += vec2(lColA, lColB); // local colour overlay (masks)
  }
  c = oklab2lin(lab);
  c = max(c, 0.0);

  // --- vignette (creative, in output space) ---
  if(abs(u_vignette.x) > 0.001){
    vec2 q = (v_uv - 0.5)*2.0; float asp = u_outSize.x/max(u_outSize.y, 1.0); float rnd = u_vig2.x, d;
    if(rnd >= 0.0){ float s = mix(1.0, asp, rnd); q.x *= s; q /= max(s, 1.0); d = length(q)/1.41421356; } // 0 = follows the frame, 1 = circle
    else { float n = 2.0 - rnd*6.0; vec2 a = abs(q); d = pow(pow(a.x, n) + pow(a.y, n), 1.0/n)/pow(2.0, 1.0/n); } // towards a rounded rectangle
    float mid = u_vignette.y, fe = max(u_vignette.z, 0.02);
    float v = smoothstep(mid - fe*0.7, mid + fe*0.7, d);
    if(u_vignette.x < 0.0){
      float k = 1.0 + u_vignette.x*v*0.9;
      if(u_vig2.y > 0.001){ float Lv = enc(dot(c, LUMA)); k = mix(k, 1.0, u_vig2.y*smoothstep(0.55, 0.95, Lv)); } // highlight priority
      c *= k;
    } else c = mix(c, vec3(1.0), u_vignette.x*v*0.6);
  }

  // --- output encode ---
  vec3 e = srgbOETF(c);
  if(u_camLutAmt > 0.001){ // camera colour: what is left between the sliders and the camera's JPEG (skin, foliage, skies)
    vec3 q = clamp(e, 0.0, 1.0)*((u_camLutN - 1.0)/u_camLutN) + 0.5/u_camLutN;
    e = mix(e, texture(u_camLut, q).rgb, u_camLutAmt);
  }
  if(u_lutAmt > 0.001){ // film emulation: user sliders act first, then the image goes 'through the film'; R/G/B curves and grain follow
    vec3 q = clamp(e, 0.0, 1.0)*((u_lutN - 1.0)/u_lutN) + 0.5/u_lutN;
    e = mix(e, texture(u_lut, q).rgb, u_lutAmt);
  }
  e.r = texture(u_curve, vec2(e.r*(255.0/256.0)+0.5/256.0, 0.5)).g;
  e.g = texture(u_curve, vec2(e.g*(255.0/256.0)+0.5/256.0, 0.5)).b;
  e.b = texture(u_curve, vec2(e.b*(255.0/256.0)+0.5/256.0, 0.5)).a;
  if(u_clipWarn == 1){ // clipping warning (display only)
    float mxe = max(e.r, max(e.g, e.b)), mne = min(e.r, min(e.g, e.b));
    if(mxe >= 0.997) e = vec3(1.0, 0.12, 0.12); else if(mne <= 0.003) e = vec3(0.15, 0.35, 1.0);
  }
  if(u_grain.x > 0.001){
    float sz = 1.0 + u_grain.y*3.0;
    vec2 gp = floor(fullPx/sz);
    float n = hash12(gp + u_seed) - 0.5;
    float n2 = hash12(gp*1.7 + 13.1 + u_seed) - 0.5;
    float lum = dot(e,LUMA); float mask = 0.25 + 0.75*(4.0*lum*(1.0-lum));
    float n3 = hash12(floor(fullPx/(sz*3.0)) + u_seed*1.37) - 0.5; // coarse clumping = roughness
    e += (n*0.75 + n2*0.25)*u_grain.x*0.22*mask*(1.0 + (u_grainRough - 0.5)*3.2*n3);
  }
  if(u_showMask >= 0) e = mix(e, vec3(1.0, 0.15, 0.25), wShow*0.6);
  if(u_outMode == 0){
    e += (hash12(outPx + u_seed*7.0) - 0.5)/255.0;
    o = vec4(clamp(e,0.0,1.0), u_maskA >= 0 ? wShow : 1.0);
  } else {
    vec3 v = floor(clamp(e,0.0,1.0)*65535.0 + 0.5);
    vec3 hi = floor(v/256.0);
    o = vec4((u_outMode == 1 ? hi : v - hi*256.0)/255.0, 1.0);
  }
}`;

// Display pass: textured quad with view transform; optional split for before/after.
const FS_DISPLAY = `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform sampler2D u_tex2; uniform float u_split; uniform int u_mode;
in vec2 v_uv; out vec4 o;
void main(){
  vec4 a = texture(u_tex, v_uv);
  if(u_mode == 1){ o = texture(u_tex2, v_uv); return; }
  if(u_mode == 2){ vec4 b = texture(u_tex2, v_uv); float line = smoothstep(0.0, 1.5/float(textureSize(u_tex,0).x), abs(v_uv.x-u_split)); o = mix(vec4(1.0), v_uv.x < u_split ? b : a, line); return; }
  o = a;
}`;

export { VS_QUAD, FS_LUM, FS_BLUR, FS_LLUM, FS_LBOX, FS_LCOEF, FS_GBRIGHT, FS_GDOWN, FS_GUP, FS_GDIR, FS_MAIN, FS_DISPLAY };
