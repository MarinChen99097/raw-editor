// Parameter schema, defaults and built-in presets.
const DEFAULTS = ({
  exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  // D-Lighting: local exposure (dark surroundings lifted, bright ones held back), 0..100
  dlighting: 0,
  temp: 0, tint: 0, vibrance: 0, saturation: 0,
  hsl: { h: [0, 0, 0, 0, 0, 0, 0, 0], s: [0, 0, 0, 0, 0, 0, 0, 0], l: [0, 0, 0, 0, 0, 0, 0, 0] },
  bw: false, bwmix: [0, 0, 0, 0, 0, 0, 0, 0],
  curves: { rgb: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] },
  grade: { s: { h: 0, s: 0, l: 0 }, m: { h: 0, s: 0, l: 0 }, h: { h: 0, s: 0, l: 0 }, g: { h: 0, s: 0, l: 0 }, balance: 0, blend: 50 },
  // parametric (region) tone curve: highlights / lights / darks / shadows with movable split points (Lightroom style)
  pcurve: { hi: 0, li: 0, da: 0, sh: 0, s1: 25, s2: 50, s3: 75 },
  // camera calibration: shadow tint and red/green/blue primary hue & saturation
  calib: { shadow: 0, rh: 0, rs: 0, gh: 0, gs: 0, bh: 0, bs: 0 },
  // profile: base rendering + slider deltas applied under the user's sliders (see PROFILES in app.js); amount 0..200 %
  profile: 'color', profileAmt: 100, camColor: 0,
  // camColor's LUT: '' = fitted to the camera's embedded JPEG, otherwise the id of one fitted to a reference photo (see saveRefLut)
  lutRef: '',
  vigRound: 0, vigHi: 0, grainRough: 50, sharpenMask: 0,
  // glow (Lightroom 2026 + mist filters): style diffusion (white mist) | blackmist | orton (Lightroom's Diffusion) | bloom | halation |
  // motion | streak; amount (mist: 25 / 50 / 75 / 100 = filter grade 1/8 ... 1); range = how far down the tones it starts (not for mist),
  // spread = how far it radiates, warmth -100..100 (halation: yellow..red), dir (degrees) and soft only for motion / streak
  glow: { style: 'diffusion', amount: 0, range: 25, spread: 50, warmth: 0, dir: 0, soft: 30, v: 3 }, // v: settings version (migrateGlow)
  clarity: 0, dehaze: 0, texture: 0, fade: 0, vignette: 0, vigMid: 50, vigFeather: 50, grain: 0, grainSize: 25,
  sharpen: 25, sharpenRadius: 1, nrLum: 0, nrColor: 15,
  geo: { rot: 0, flipH: false, flipV: false, angle: 0, crop: { x: 0, y: 0, w: 1, h: 1 }, aspect: 'free',
    // perspective transform (vertical, horizontal, rotate, aspect, scale %, offset), Upright homography (row-major 3x3) and Constrain Crop
    tr: { v: 0, h: 0, rot: 0, asp: 0, scale: 100, ox: 0, oy: 0 }, upright: null, uprightMode: 'off', constrain: true },
  // lens correction: auto = use the camera's embedded profile (Sony / Fujifilm / DNG) or lensfun; amounts in %;
  // jpeg = where the profile has no distortion data, follow what the camera did to its own JPEG (fitLensFromJpeg)
  lens: { auto: true, dist: 100, vig: 100, ca: true, jpeg: true, manDist: 0, manVig: 0, caR: 0, caB: 0, defringe: 0 },
  // film emulation LUT (see filmluts.js): id '' = none, amount in %
  film: { id: '', amount: 100 },
  // local adjustments: [{id, type:'linear'|'radial'|'brush', ...geometry, adj:{...}, invert, lumLo, lumHi, opacity}]
  masks: [],
  // point colour: [{L, a, b (picked, oklab), hue, sat, lum, range}] up to 4
  pointColors: [],
  // spot removal / red eye (see heal module in app.js)
  spots: []
});
// defaults for one local-adjustment mask (slider paths 'M.xxx' resolve against the active mask)
const PC_DEFAULTS = { hue: 0, sat: 0, lum: 0, range: 40 };
const MASK_DEFAULTS = { invert: false, opacity: 100, lumLo: 0, lumHi: 100, feather: 50, angle: 0, amount: 100, colorRange: { on: false, L: 0, a: 0, b: 0, amt: 40 },
  adj: { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temp: 0, tint: 0, saturation: 0, clarity: 0, dehaze: 0, texture: 0, sharpen: 0, hue: 0, noise: 0, colorHue: 30, colorSat: 0, glow: 0 } };
const HSL_NAMES = ['紅', '橙', '黃', '綠', '青', '藍', '紫', '洋紅'];
const HSL_COLORS = ['#ff4d4d', '#ff9a3c', '#ffe04d', '#5fd65f', '#3fd0d0', '#4d7cff', '#a35cff', '#ff5cc8'];

const PRESETS = [
  // mist filters (Tiffen Pro-Mist / Black Pro-Mist grades 1/8, 1/4, 1/2) and Lightroom-style glows
  { id: 'mist_18', cat: 'glow', name: '白柔 1/8', d: '淡淡的乳白光霧，亮部微微發散', p: {glow:{style:'diffusion',amount:25,spread:50,v:3}} },
  { id: 'mist_14', cat: 'glow', name: '白柔 1/4', d: '明顯的白柔焦，暗部變淡、對比變柔', p: {glow:{style:'diffusion',amount:50,spread:50,v:3}} },
  { id: 'mist_12', cat: 'glow', name: '白柔 1/2', d: '濃厚的粉彩光霧', p: {glow:{style:'diffusion',amount:75,spread:50,v:3}} },
  { id: 'bmist_18', cat: 'glow', name: '黑柔 1/8', d: '亮部周圍一點柔光，黑色維持深黑', p: {glow:{style:'blackmist',amount:25,spread:50,v:3}} },
  { id: 'bmist_14', cat: 'glow', name: '黑柔 1/4', d: '電影感的高光柔化', p: {glow:{style:'blackmist',amount:50,spread:50,v:3}} },
  { id: 'bmist_12', cat: 'glow', name: '黑柔 1/2', d: '強烈的高光光暈，對比保留', p: {glow:{style:'blackmist',amount:75,spread:50,v:3}} },
  { id: 'glow_dream', cat: 'glow', name: '暖光夢境', d: 'Lightroom 式漫射，暖色、夢幻', p: {glow:{style:'orton',amount:45,range:70,spread:60,warmth:25,v:3}} },
  { id: 'glow_halation', cat: 'glow', name: '底片暈光', d: '亮光旁泛紅的底片暈光', p: {glow:{style:'halation',amount:60,range:20,spread:50,warmth:20,v:3}} },
  { id: 'glow_cine', cat: 'glow', name: '電影光暈', d: '亮部向外綻放、帶一點暖色', p: {glow:{style:'bloom',amount:50,range:20,spread:55,warmth:15,v:3}} },
  { id: 'natural', cat: 'basic', name: '自然增強', d: '小幅提升對比與鮮豔度', p: {contrast:10,vibrance:20,clarity:10,shadows:10,highlights:-10} },
  { id: 'soft_portrait', cat: 'basic', name: '人像柔和', d: '柔化膚質、低對比', p: {contrast:-8,highlights:-15,shadows:15,vibrance:10,saturation:-5,clarity:-8,fade:10,hsl:{s:[0,-10,0,0,0,0,0,0],l:[0,8,0,0,0,0,0,0]},grade:{h:{h:45,s:6,l:0}}} },
  { id: 'vivid_land', cat: 'basic', name: '鮮豔風景', d: '天空更藍、綠更濃', p: {contrast:15,vibrance:35,saturation:10,clarity:20,dehaze:15,hsl:{s:[0,0,0,10,10,15,0,0],l:[0,0,0,-5,0,-10,0,0]}} },
  { id: 'street', cat: 'basic', name: '高對比街拍', d: '低飽和、硬調、暗角', p: {contrast:35,blacks:-20,clarity:25,saturation:-20,vignette:-30,grain:15,highlights:-15} },
  { id: 'dreamy', cat: 'basic', name: '柔焦夢幻', d: '柔光、暖調', p: {clarity:-30,contrast:-10,highlights:-15,shadows:15,saturation:5,temp:5,fade:15,vignette:-10} },
  { id: 'hdr', cat: 'basic', name: 'HDR 細節', d: '亮暗部都拉回來', p: {highlights:-60,shadows:60,whites:10,blacks:-10,clarity:35,dehaze:10,vibrance:15} },
  { id: 'fuji_provia', cat: 'fuji', name: 'Provia 標準', d: 'PROVIA · 富士預設色，自然中等飽和', p: {contrast:8,highlights:-6,shadows:4,vibrance:6,saturation:2,hsl:{h:[0,0,-2,-3,0,0,0,0],s:[0,-4,0,5,0,5,0,-4],l:[0,0,0,0,0,-4,0,0]},curves:{rgb:[[0,0],[0.251,0.243],[0.502,0.51],[0.753,0.765],[1,1]]}} },
  { id: 'fuji_velvia', cat: 'fuji', name: 'Velvia 鮮豔', d: 'Velvia · 高飽和高對比，風景用', p: {contrast:20,highlights:-12,shadows:-8,whites:5,blacks:-9,vibrance:15,saturation:10,clarity:8,texture:6,dehaze:4,hsl:{h:[0,0,0,0,0,4,0,0],s:[12,8,10,18,6,16,12,8],l:[-5,0,0,-10,0,-14,0,0]},curves:{rgb:[[0,0],[0.188,0.149],[0.502,0.51],[0.784,0.827],[1,1]]},grade:{s:{h:220,s:5,l:0}},vignette:-5} },
  { id: 'fuji_astia', cat: 'fuji', name: 'Astia 柔和', d: 'ASTIA · 柔和反差，膚色好看', p: {contrast:-6,highlights:-11,shadows:8,whites:-2,blacks:-1,vibrance:5,clarity:-5,texture:-3,hsl:{h:[0,2,0,0,0,0,0,0],s:[-4,-6,6,6,6,12,0,0],l:[0,6,4,0,0,-2,0,0]},curves:{rgb:[[0,0.008],[0.235,0.224],[0.502,0.502],[0.753,0.753],[1,0.98]]},grade:{h:{h:45,s:5,l:0}}} },
  { id: 'fuji_classic_chrome', cat: 'fuji', name: '經典正片', d: 'Classic Chrome · 低飽和、陰影偏冷', p: {contrast:15,highlights:-18,shadows:-12,blacks:-11,vibrance:-5,saturation:-10,clarity:5,texture:4,hsl:{h:[3,-2,-5,-6,0,-8,0,0],s:[-8,-10,-15,-25,-12,-12,-25,-25],l:[-5,0,-5,-12,0,-10,0,0]},curves:{rgb:[[0,0.012],[0.188,0.133],[0.502,0.494],[0.769,0.788],[1,0.988]]},grade:{s:{h:210,s:10,l:0},h:{h:50,s:4,l:0},balance:-5},grain:15,grainSize:25,vignette:-6} },
  { id: 'fuji_classic_neg', cat: 'fuji', name: '經典負片', d: 'Classic Neg · 硬調、青綠陰影', p: {contrast:12,highlights:-7,shadows:-4,whites:5,blacks:-6,vibrance:5,saturation:-5,clarity:6,hsl:{h:[6,3,-3,6,0,-6,0,0],s:[0,-4,-20,-12,-10,-8,0,0],l:[-5,0,0,-6,0,-8,0,0]},curves:{rgb:[[0,0.02],[0.188,0.122],[0.502,0.502],[0.784,0.839],[1,1]]},grade:{s:{h:175,s:16,l:0},h:{h:345,s:10,l:0},balance:-10},grain:20,grainSize:30,vignette:-6} },
  { id: 'fuji_nostalgic_neg', cat: 'fuji', name: '懷舊負片', d: 'Nostalgic Neg · 琥珀暖調、柔和陰影', p: {contrast:-8,highlights:-9,shadows:12,whites:-2,blacks:7,vibrance:6,clarity:-5,hsl:{h:[2,-2,-5,-8,0,0,0,0],s:[0,6,0,-12,-8,-8,0,0],l:[0,6,6,0,0,0,0,0]},curves:{rgb:[[0,0.055],[0.251,0.271],[0.502,0.514],[0.753,0.753],[1,0.965]]},grade:{s:{h:40,s:13,l:0},m:{h:40,s:8,l:0},h:{h:42,s:16,l:0},balance:5},grain:15,grainSize:25} },
  { id: 'fuji_pro_neg_hi', cat: 'fuji', name: 'Pro Neg Hi', d: '人像負片 · 稍硬調、低飽和', p: {contrast:12,highlights:-9,whites:2,blacks:-5,saturation:-6,clarity:2,hsl:{h:[0,0,0,-3,0,0,0,0],s:[0,-4,-8,-8,0,-6,0,0],l:[0,5,0,0,0,-4,0,0]},curves:{rgb:[[0,0.008],[0.22,0.192],[0.502,0.51],[0.769,0.792],[1,0.992]]},grade:{h:{h:44,s:5,l:0}}} },
  { id: 'fuji_pro_neg_std', cat: 'fuji', name: 'Pro Neg Std', d: '人像負片 · 最柔和、低飽和', p: {contrast:-10,highlights:-9,shadows:10,whites:-3,blacks:2,saturation:-10,clarity:-5,texture:-3,hsl:{h:[0,0,0,-3,0,0,0,0],s:[-5,-6,-6,-10,0,-5,0,0],l:[0,5,0,0,0,0,0,0]},curves:{rgb:[[0,0.016],[0.251,0.255],[0.502,0.506],[0.753,0.745],[1,0.98]]},grade:{h:{h:44,s:5,l:0}}} },
  { id: 'fuji_eterna', cat: 'fuji', name: 'Eterna 電影', d: 'ETERNA · 平淡低飽和、陰影通透', p: {contrast:-18,highlights:-15,shadows:14,whites:-6,blacks:7,vibrance:-5,saturation:-18,clarity:-6,hsl:{h:[0,0,0,3,0,-5,0,0],s:[-6,-6,-12,-15,0,-5,0,0],l:[0,5,0,0,0,0,0,0]},curves:{rgb:[[0,0.055],[0.251,0.275],[0.502,0.502],[0.753,0.737],[1,0.949]]},grade:{s:{h:195,s:8,l:0},h:{h:42,s:4,l:0}},grain:10,grainSize:20} },
  { id: 'fuji_eterna_bleach_bypass', cat: 'fuji', name: 'Eterna 漂白', d: 'Bleach Bypass · 高反差、近黑白', p: {contrast:30,highlights:-15,shadows:-8,whites:6,blacks:-9,vibrance:-15,saturation:-35,clarity:15,texture:8,hsl:{h:[0,0,0,0,0,-4,0,0],s:[-10,-12,-20,-25,-20,-10,-20,-20],l:[0,0,0,0,0,-6,0,0]},curves:{rgb:[[0,0.012],[0.188,0.118],[0.502,0.502],[0.792,0.839],[1,0.992]]},grade:{s:{h:210,s:10,l:0},h:{h:210,s:4,l:0},balance:-5},grain:15,grainSize:25,vignette:-8} },
  { id: 'fuji_reala_ace', cat: 'fuji', name: 'Reala Ace', d: 'REALA ACE · 忠實色彩、亮部清爽', p: {contrast:8,highlights:-6,shadows:8,whites:4,blacks:-4,vibrance:6,saturation:-6,clarity:3,hsl:{l:[-3,0,0,-4,0,-6,0,0]},curves:{rgb:[[0,0],[0.22,0.208],[0.502,0.522],[0.769,0.796],[1,1]]}} },
  { id: 'fuji_acros', cat: 'fuji', name: 'Acros 黑白', d: 'ACROS · 細膩灰階、細顆粒', p: {contrast:15,highlights:-12,shadows:4,whites:7,blacks:-12,clarity:8,texture:12,curves:{rgb:[[0,0.012],[0.188,0.133],[0.502,0.502],[0.784,0.82],[1,0.988]]},grain:20,grainSize:20,vignette:-6,bw:true,bwmix:[10,8,5,0,-8,-15,-8,0]} },
  { id: 'matte_airy', cat: 'japanese', name: '霧面日系', d: '霧面黑、淡暖、細顆粒', p: {exposure:0.3,contrast:-15,blacks:20,fade:30,highlights:-20,saturation:-10,temp:5,grain:10,grade:{s:{h:220,s:6,l:0}}} },
  { id: 'fresh_green', cat: 'japanese', name: '清新綠意', d: '綠色明亮偏黃綠', p: {exposure:0.2,contrast:-5,vibrance:15,temp:-5,highlights:-10,shadows:10,hsl:{h:[0,0,10,10,0,0,0,0],s:[0,0,0,-10,0,0,0,0],l:[0,0,0,10,0,0,0,0]}} },
  { id: 'jp_fresh', cat: 'japanese', name: '日系清新', d: '明亮低反差、綠偏薄荷', p: {exposure:0.6,contrast:-20,highlights:-24,shadows:32,whites:6,blacks:9,temp:-8,vibrance:10,saturation:-5,clarity:-10,dehaze:-2,hsl:{h:[0,0,0,12,0,-6,0,0],s:[0,-10,0,-25,0,-10,-30,-30],l:[0,12,0,10,10,0,0,-10]},curves:{rgb:[[0,0.039],[0.251,0.282],[0.502,0.518],[1,1]]},grade:{s:{h:200,s:8,l:0},h:{h:50,s:8,l:0}}} },
  { id: 'jp_airy', cat: 'japanese', name: '空氣感', d: '透明感 · 高亮、低飽和、淡青', p: {exposure:0.8,contrast:-15,highlights:-30,shadows:32,whites:9,blacks:12,temp:-10,saturation:-10,clarity:-10,texture:-10,dehaze:-12,hsl:{h:[0,0,0,12,0,-8,0,0],s:[-10,-5,-20,-35,0,-15,0,0],l:[0,10,0,10,20,10,0,0]},curves:{rgb:[[0,0.098],[0.251,0.314],[0.753,0.804],[1,0.98]],r:[[0,0],[0.502,0.482],[1,1]],b:[[0,0.039],[0.502,0.518],[1,1]]},grade:{s:{h:210,s:10,l:0},h:{h:200,s:5,l:0}}} },
  { id: 'jp_film_emo', cat: 'japanese', name: '日系膠片', d: 'エモい · 褪色黑、暖亮部、顆粒', p: {exposure:0.1,contrast:10,highlights:-15,shadows:16,whites:-6,blacks:6,temp:8,vibrance:-10,saturation:-10,texture:-8,dehaze:-4,hsl:{h:[4,-4,0,-12,0,-16,0,0],s:[-15,10,-20,-35,0,-15,0,0]},curves:{rgb:[[0,0.118],[0.251,0.243],[0.502,0.502],[0.753,0.769],[1,0.941]],r:[[0,0],[0.251,0.212],[0.502,0.502],[0.753,0.784],[1,1]],g:[[0,0.051],[0.247,0.267],[0.498,0.49],[0.737,0.741],[1,1]],b:[[0,0.039],[0.502,0.502],[1,0.973]]},grade:{s:{h:175,s:16,l:0},h:{h:40,s:13,l:0}},grain:25,grainSize:25,vignette:-10} },
  { id: 'jp_portrait_cream', cat: 'japanese', name: '奶油肌', d: '人像 · 柔亮膚色、低對比', p: {exposure:0.6,contrast:-15,highlights:-39,shadows:8,whites:-30,blacks:27,temp:5,saturation:-10,clarity:-10,texture:-15,dehaze:-2,hsl:{h:[0,2,0,-12,0,0,0,0],s:[-12,-20,-30,-45,0,0,0,0],l:[5,18,0,0,0,0,0,0]},grade:{s:{h:189,s:7,l:0},h:{h:313,s:4,l:0}}} },
  { id: 'jp_summer_sea', cat: 'japanese', name: '夏日青藍', d: '海邊天空更青、白色乾淨', p: {exposure:0.5,contrast:-5,highlights:-36,shadows:20,blacks:9,temp:-10,vibrance:15,dehaze:6,hsl:{h:[0,0,0,0,4,-10,0,0],s:[0,-10,-20,-25,15,20,0,0],l:[0,20,0,0,10,0,0,0]},grade:{s:{h:200,s:13,l:0},h:{h:215,s:7,l:0}}} },
  { id: 'kr_milktea', cat: 'japanese', name: '奶茶色', d: '韓系 · 暖棕低飽和、綠變卡其', p: {exposure:0.3,contrast:-15,highlights:-36,shadows:16,whites:-24,blacks:15,temp:8,tint:2,vibrance:10,saturation:-15,dehaze:8,hsl:{h:[4,0,-6,-24,0,0,-9,0],s:[-10,-10,-12,-40,0,0,-11,0],l:[-5,5,5,-8,0,0,0,0]},grade:{s:{h:35,s:13,l:0},m:{h:38,s:8,l:0},h:{h:42,s:12,l:0},balance:5}} },
  { id: 'vintage_warm', cat: 'cinematic', name: '復古暖調', d: '暖黃、褪色、暗角', p: {temp:15,tint:5,contrast:-5,fade:20,saturation:-15,vignette:-25,grain:20,grade:{h:{h:50,s:15,l:0},s:{h:30,s:10,l:0}}} },
  { id: 'cool_night', cat: 'cinematic', name: '冷調藍夜', d: '偏藍、壓暗、暗角', p: {temp:-15,exposure:-0.3,contrast:15,shadows:10,saturation:-5,vignette:-20,grade:{s:{h:240,s:15,l:0}}} },
  { id: 'cine_nostalgic', cat: 'cinematic', name: '懷舊電影', d: '褪色黑、青陰影、暖亮部、顆粒', p: {exposure:-0.15,contrast:10,highlights:-21,shadows:12,whites:-9,blacks:-6,temp:6,tint:3,vibrance:-5,saturation:-12,clarity:-5,hsl:{h:[0,0,0,-12,0,0,0,0],s:[0,-8,-12,-20,0,-12,0,0],l:[0,8,0,0,0,-5,0,0]},curves:{rgb:[[0,0.086],[0.196,0.165],[0.502,0.502],[0.753,0.769],[1,0.933]]},grade:{s:{h:185,s:20,l:0},m:{h:40,s:7,l:0},h:{h:42,s:16,l:0},balance:-15},grain:30,grainSize:30,vignette:-15,vigFeather:80} },
  { id: 'cine_hk_wkw', cat: 'cinematic', name: '港風王家衛', d: '青綠陰影、暖紅亮部、濃紅', p: {exposure:-0.3,contrast:20,highlights:-21,shadows:16,whites:-9,blacks:-6,temp:10,tint:-6,vibrance:10,clarity:-8,texture:-10,hsl:{h:[0,-4,-6,20,-8,-8,0,0],s:[25,-12,10,-10,20,10,0,15],l:[8,10,10,-15,-10,-10,0,0]},curves:{rgb:[[0,0.078],[0.251,0.227],[0.502,0.502],[0.753,0.776],[1,0.933]]},grade:{s:{h:165,s:23,l:0},h:{h:40,s:20,l:0},balance:-10},grain:30,grainSize:35,vignette:-15} },
  { id: 'cine_hk_warm', cat: 'cinematic', name: '港風暖黃', d: '暖黃復古、柔和、亮膚', p: {exposure:0.5,contrast:-12,highlights:-21,shadows:20,whites:-9,blacks:6,temp:15,tint:-8,vibrance:10,saturation:-8,clarity:-8,texture:-12,dehaze:-4,hsl:{h:[-6,-6,2,0,0,0,0,0],s:[15,-12,-8,0,0,0,0,0],l:[8,12,8,0,0,0,0,0]},grade:{s:{h:180,s:7,l:0},h:{h:45,s:16,l:0}},grain:15,grainSize:25,vignette:-15,vigMid:50,vigFeather:60} },
  { id: 'cine_teal_orange', cat: 'cinematic', name: '青橙電影', d: '青色陰影、橘色膚色與亮部', p: {contrast:25,highlights:-24,shadows:16,whites:6,blacks:-9,temp:-5,vibrance:10,clarity:10,dehaze:4,hsl:{h:[0,0,-12,-16,-8,-8,0,0],s:[10,15,-15,-40,20,15,0,0],l:[0,10,0,0,0,-10,0,0]},curves:{rgb:[[0,0.02],[0.251,0.204],[0.502,0.502],[0.753,0.808],[1,0.98]],b:[[0,0.071],[0.502,0.502],[1,0.961]]},grade:{s:{h:200,s:29,l:0},m:{h:35,s:7,l:0},h:{h:35,s:23,l:0},balance:-10},grain:10,grainSize:25,vignette:-12} },
  { id: 'cine_vintage_fade', cat: 'cinematic', name: '復古褪色', d: '老照片 · 乳白黑、暖棕、粗顆粒', p: {exposure:0.05,contrast:-15,highlights:-15,shadows:20,whites:-12,blacks:6,temp:10,tint:5,vibrance:-10,saturation:-15,clarity:-10,dehaze:-2,hsl:{h:[4,0,-8,0,0,0,0,0],s:[-10,-10,-25,-35,-20,-30,-20,0],l:[0,0,0,0,0,10,0,0]},curves:{rgb:[[0,0.11],[0.259,0.298],[0.502,0.541],[0.741,0.784],[1,0.941]],r:[[0,0.071],[0.255,0.235],[1,1]],g:[[0,0.051],[0.235,0.224],[1,1]],b:[[0,0.039],[0.255,0.2],[1,1]]},grade:{s:{h:48,s:23,l:0},h:{h:55,s:13,l:0}},grain:30,grainSize:40,vignette:-10} },
  { id: 'cine_moody_forest', cat: 'cinematic', name: '暗黑 Moody', d: '壓暗、低飽和、綠變橄欖', p: {exposure:-0.35,contrast:20,highlights:-27,shadows:8,whites:-12,blacks:-6,vibrance:-10,saturation:-15,clarity:10,texture:8,dehaze:4,hsl:{h:[0,0,-8,-16,0,0,0,0],s:[0,-5,-30,-35,-10,-25,0,0],l:[0,15,-15,-20,-10,-10,0,0]},curves:{rgb:[[0,0.059],[0.188,0.141],[0.502,0.49],[0.753,0.761],[1,0.949]]},grade:{s:{h:160,s:16,l:0},h:{h:40,s:8,l:0},balance:-10},grain:25,grainSize:30,vignette:-18} },
  { id: 'night_neon_cyber', cat: 'cinematic', name: '夜景霓虹', d: '賽博 · 冷藍陰影、洋紅亮部', p: {exposure:-0.3,contrast:30,highlights:-30,shadows:16,whites:9,blacks:-15,temp:-15,tint:12,vibrance:10,clarity:20,texture:10,dehaze:12,hsl:{h:[8,0,0,-40,0,0,0,0],s:[0,-20,-45,-70,25,20,30,40],l:[0,0,0,0,0,-8,8,8]},curves:{rgb:[[0,0.02],[0.18,0.125],[0.502,0.502],[0.8,0.855],[1,0.961]]},grade:{s:{h:220,s:33,l:0},h:{h:320,s:26,l:0},balance:10},grain:20,grainSize:30,vignette:-20} },
  { id: 'soft_neg', cat: 'film', name: '淡雅負片', d: '低飽和、青陰影、暖亮部', p: {contrast:20,saturation:-20,fade:8,hsl:{h:[-5,0,0,0,0,0,0,0],s:[5,0,0,-20,0,0,0,0],l:[0,0,0,-10,0,-10,0,0]},grade:{s:{h:180,s:10,l:0},h:{h:55,s:10,l:0}},curves:{rgb:[[0,0.04],[0.5,0.5],[1,0.98]]}} },
  { id: 'film_vivid', cat: 'film', name: '鮮明底片', d: '高飽和、紅綠藍更濃', p: {contrast:25,vibrance:40,saturation:20,blacks:-10,shadows:-5,hsl:{s:[15,0,0,20,0,20,0,0]}} },
  { id: 'film_portra_400', cat: 'film', name: 'Portra 400', d: '柯達人像底片 · 暖膚、低反差', p: {exposure:0.3,contrast:-10,highlights:-21,shadows:24,whites:-5,blacks:8,temp:5,tint:3,vibrance:-5,saturation:-5,clarity:-5,hsl:{h:[3,0,-5,-6,0,-4,0,0],s:[0,-3,-8,-20,-10,-15,0,0],l:[4,12,0,0,0,-8,0,0]},curves:{rgb:[[0,0.039],[0.125,0.118],[0.251,0.243],[0.502,0.522],[0.753,0.784],[1,0.965]],r:[[0,0],[0.271,0.271],[0.835,0.855],[1,1]],g:[[0,0],[0.204,0.184],[0.741,0.769],[1,1]],b:[[0,0],[0.161,0.18],[0.906,0.894],[1,1]]},grade:{s:{h:215,s:5,l:0},h:{h:45,s:13,l:0}},grain:20,grainSize:25} },
  { id: 'film_gold_200', cat: 'film', name: 'Gold 200', d: '柯達 · 金黃暖調、紅黃飽和', p: {exposure:0.15,contrast:5,highlights:-15,shadows:8,whites:-3,blacks:7,temp:10,tint:4,vibrance:12,saturation:5,hsl:{h:[4,0,-6,-14,-6,-5,0,0],s:[12,12,20,-10,-6,-12,-15,-10],l:[0,8,8,0,0,-8,0,0]},curves:{rgb:[[0,0.055],[0.125,0.141],[0.251,0.263],[0.502,0.541],[0.753,0.824],[1,0.98]]},grade:{s:{h:40,s:7,l:0},h:{h:50,s:20,l:0},balance:-10},grain:25,grainSize:25} },
  { id: 'film_ektar_100', cat: 'film', name: 'Ektar 100', d: '柯達 · 高飽和、深藍天空', p: {contrast:20,highlights:-15,shadows:4,whites:4,blacks:-7,temp:3,tint:3,vibrance:12,saturation:8,clarity:5,hsl:{h:[4,0,0,0,0,0,0,0],s:[15,8,8,15,10,15,0,5],l:[-5,0,0,-10,0,-12,0,0]},curves:{rgb:[[0,0.008],[0.188,0.157],[0.502,0.51],[0.784,0.824],[1,0.988]]},grade:{s:{h:212,s:8,l:0},h:{h:45,s:5,l:0}},grain:5,grainSize:10} },
  { id: 'film_superia_400', cat: 'film', name: 'Superia 400', d: '富士日常底片 · 青綠陰影', p: {contrast:12,highlights:-12,shadows:4,whites:3,blacks:-3,tint:-3,vibrance:10,saturation:5,hsl:{h:[-4,0,0,4,0,-4,0,0],s:[10,0,-5,8,0,-5,0,0]},curves:{rgb:[[0,0.024],[0.176,0.157],[0.439,0.463],[0.596,0.643],[0.843,0.878],[1,1]]},grade:{s:{h:160,s:16,l:0},h:{h:340,s:7,l:0},balance:-10},grain:30,grainSize:30} },
  { id: 'film_pro_400h', cat: 'film', name: 'Pro 400H', d: '富士 · 粉嫩、低反差、偏青綠', p: {exposure:0.4,contrast:-18,highlights:-18,shadows:20,whites:-6,blacks:9,temp:-4,tint:2,vibrance:-8,saturation:-6,clarity:-8,hsl:{h:[0,0,0,8,-4,0,0,0],s:[-6,-8,-6,-15,-5,-10,0,-6],l:[0,10,0,0,0,0,0,0]},curves:{rgb:[[0,0.071],[0.125,0.157],[0.251,0.286],[0.502,0.514],[0.753,0.745],[1,0.949]]},grade:{s:{h:180,s:16,l:0},h:{h:45,s:8,l:0},balance:-10},grain:18,grainSize:22} },
  { id: 'film_cinestill_800t', cat: 'film', name: 'CineStill 800T', d: '鎢絲燈電影底片 · 冷青陰影、夜景', p: {exposure:0.2,contrast:5,highlights:-24,shadows:20,whites:-9,blacks:3,temp:-10,tint:-4,vibrance:8,clarity:-6,dehaze:-2,hsl:{h:[4,0,-4,12,8,-5,0,0],s:[12,0,-10,-20,5,8,0,0],l:[-4,0,0,-8,-6,-10,0,0]},curves:{rgb:[[0,0.055],[0.125,0.118],[0.251,0.235],[0.502,0.502],[0.753,0.769],[1,0.941]]},grade:{s:{h:200,s:23,l:0},h:{h:25,s:20,l:0},balance:-10},grain:30,grainSize:30,vignette:-6} },
  { id: 'mono_classic', cat: 'bw', name: '黑白經典', d: '中反差黑白、細顆粒', p: {bw:true,contrast:20,clarity:15,grain:15,bwmix:[10,0,10,0,0,-20,0,0]} },
  { id: 'mono_punch', cat: 'bw', name: '黑白高反差', d: '濃黑亮白、天空壓暗', p: {bw:true,contrast:45,blacks:-25,whites:15,clarity:30,grain:25,bwmix:[30,0,0,0,0,-40,0,0]} },
  { id: 'bw_tri_x_400', cat: 'bw', name: 'Tri-X 400', d: '柯達黑白 · 濃黑、明顯顆粒', p: {contrast:25,highlights:-9,shadows:-4,whites:7,blacks:-13,clarity:12,texture:12,curves:{rgb:[[0,0.012],[0.188,0.122],[0.502,0.502],[0.784,0.835],[1,1]]},grain:40,grainSize:30,vignette:-8,bw:true,bwmix:[15,12,5,-8,-12,-20,-10,0]} },
  { id: 'bw_hp5_plus', cat: 'bw', name: 'HP5 Plus', d: 'Ilford 黑白 · 中反差、柔和灰階', p: {contrast:10,highlights:-12,shadows:4,whites:5,blacks:-7,clarity:8,texture:6,curves:{rgb:[[0,0],[0.157,0.118],[0.502,0.502],[0.784,0.816],[1,1]]},grain:45,grainSize:35,vignette:-6,bw:true,bwmix:[15,15,10,-6,-10,-18,-10,0]} },
  { id: 'master_moriyama', cat: 'master', name: '森山大道風', d: 'Daido Moriyama · 粗顆粒高反差黑白', p: {exposure:-0.2,contrast:70,highlights:-9,shadows:-28,whites:21,blacks:-27,clarity:40,texture:20,dehaze:8,curves:{rgb:[[0,0],[0.125,0.063],[0.251,0.196],[0.502,0.502],[0.753,0.792],[1,1]]},grain:65,grainSize:45,vignette:-30,bw:true,bwmix:[-5,-15,-15,-20,-10,10,10,0]} },
  { id: 'master_fanho', cat: 'master', name: '何藩風', d: 'Fan Ho · 光影朦朧的港式黑白', p: {exposure:-0.1,contrast:40,highlights:-18,shadows:-16,whites:18,blacks:-24,clarity:-10,dehaze:-5,curves:{rgb:[[0,0],[0.196,0.118],[0.502,0.486],[0.784,0.843],[1,1]]},grain:15,grainSize:20,vignette:-30,bw:true,bwmix:[20,15,5,-15,-15,-35,-10,0]} },
  { id: 'master_hamada', cat: 'master', name: '濱田英明風', d: 'Hideaki Hamada · 柔亮自然、Portra 感', p: {exposure:0.5,contrast:-15,highlights:-24,shadows:24,blacks:6,temp:5,tint:2,vibrance:-5,saturation:-8,clarity:-8,hsl:{h:[0,-2,-6,-10,0,-4,0,0],s:[0,-5,-5,-22,-10,-15,-15,-10],l:[0,12,0,5,0,5,0,0]},curves:{rgb:[[0,0.055],[0.251,0.282],[0.502,0.525],[0.753,0.776],[1,0.98]]},grade:{s:{h:205,s:7,l:0},h:{h:45,s:10,l:0}},grain:12,grainSize:20} },
  { id: 'master_kawauchi', cat: 'master', name: '川內倫子風', d: 'Rinko Kawauchi · 淡雅過曝、粉嫩', p: {exposure:0.7,contrast:-25,highlights:-27,shadows:28,whites:3,blacks:12,temp:-6,tint:4,vibrance:-10,saturation:-15,clarity:-15,texture:-10,dehaze:-5,hsl:{h:[0,0,0,12,0,-6,0,0],s:[-10,-10,-15,-30,-10,-20,-20,-10],l:[5,12,10,10,10,15,0,5]},curves:{rgb:[[0,0.125],[0.251,0.333],[0.502,0.573],[0.753,0.808],[1,0.973]]},grade:{s:{h:190,s:10,l:0},h:{h:55,s:7,l:0},balance:-10},grain:12,grainSize:22} },
  { id: 'master_ueda', cat: 'master', name: '植田正治風', d: 'Shoji Ueda · 柔和平靜的黑白', p: {exposure:0.1,contrast:5,highlights:-15,shadows:8,whites:6,blacks:-12,clarity:-5,curves:{rgb:[[0,0.024],[0.251,0.243],[0.502,0.518],[0.753,0.784],[1,0.98]]},grain:10,grainSize:15,bw:true,bwmix:[5,5,5,-5,5,10,0,0]} },
  { id: 'master_leiter', cat: 'master', name: '索爾・雷特風', d: 'Saul Leiter · 低調畫意、紅色點綴', p: {exposure:0.1,contrast:-10,highlights:-21,shadows:-4,blacks:-3,temp:8,tint:3,vibrance:-15,saturation:-8,clarity:-10,texture:-5,dehaze:-2,hsl:{h:[6,0,-4,0,0,0,0,0],s:[15,-5,10,-35,-25,-25,-20,-10],l:[-10,0,-10,-10,0,-5,0,0]},curves:{rgb:[[0,0.071],[0.251,0.243],[0.502,0.518],[0.753,0.769],[1,0.961]]},grade:{s:{h:180,s:16,l:0},h:{h:45,s:13,l:0},balance:-5},grain:25,grainSize:30,vignette:-10} },
  { id: 'master_eggleston', cat: 'master', name: '艾格斯頓風', d: 'William Eggleston · 濃郁染印色彩', p: {contrast:20,highlights:-12,shadows:4,whites:6,blacks:-9,temp:6,tint:2,vibrance:10,saturation:8,clarity:5,hsl:{h:[0,0,-4,-4,0,-4,0,0],s:[20,5,10,10,5,15,0,0],l:[-10,0,0,-10,0,-15,0,0]},curves:{rgb:[[0,0],[0.251,0.227],[0.502,0.502],[0.753,0.784],[1,1]]},grade:{s:{h:30,s:7,l:0},h:{h:45,s:10,l:0},balance:5},grain:10,grainSize:20,vignette:-10} },
  { id: 'master_mccurry', cat: 'master', name: '麥凱瑞風', d: 'Steve McCurry · Kodachrome 濃暖', p: {contrast:20,highlights:-15,shadows:8,whites:3,blacks:-9,temp:5,vibrance:10,saturation:5,texture:5,hsl:{h:[4,-2,-6,4,0,4,0,0],s:[18,8,5,-12,0,0,0,0],l:[-5,10,0,0,0,-10,0,0]},curves:{rgb:[[0,0.031],[0.251,0.227],[0.502,0.502],[0.753,0.784],[1,0.98]]},grade:{s:{h:215,s:7,l:0},h:{h:42,s:13,l:0},balance:10},grain:12,grainSize:20} },
  { id: 'master_herzog', cat: 'master', name: '赫佐格風', d: 'Fred Herzog · 50 年代街頭 Kodachrome', p: {exposure:-0.1,contrast:25,highlights:-12,shadows:-8,whites:3,blacks:-12,temp:3,vibrance:5,clarity:5,hsl:{h:[4,0,-4,-8,0,-8,0,0],s:[25,5,10,-15,10,15,0,0],l:[-5,0,0,-5,0,-15,0,0]},curves:{rgb:[[0,0],[0.165,0.118],[0.502,0.502],[0.835,0.894],[1,1]]},grade:{s:{h:220,s:10,l:0},h:{h:45,s:10,l:0}},grain:20,grainSize:25,vignette:-10} },
  { id: 'master_meyerowitz', cat: 'master', name: '麥爾羅維茨風', d: 'Joel Meyerowitz · 柔光粉彩', p: {exposure:0.3,contrast:-15,highlights:-24,shadows:24,whites:6,blacks:6,temp:3,tint:4,vibrance:5,saturation:-8,clarity:-5,hsl:{h:[0,0,0,4,0,-4,0,0],s:[-5,-5,-5,-15,-5,-10,5,5],l:[5,10,10,5,5,8,5,5]},curves:{rgb:[[0,0.039],[0.251,0.275],[0.502,0.525],[0.753,0.784],[1,0.988]]},grade:{s:{h:230,s:8,l:0},h:{h:45,s:10,l:0},balance:10},grain:5,grainSize:15} },
  { id: 'master_webb', cat: 'master', name: '亞歷克斯・韋伯風', d: 'Alex Webb · 濃烈色彩、深黑陰影', p: {exposure:-0.2,contrast:35,highlights:-18,shadows:-20,whites:9,blacks:-21,vibrance:12,saturation:10,clarity:10,dehaze:4,hsl:{h:[0,0,-4,-8,0,-4,0,0],s:[20,10,12,-15,5,15,0,10],l:[0,5,0,0,0,-15,0,0]},curves:{rgb:[[0,0],[0.196,0.125],[0.502,0.502],[0.804,0.871],[1,1]]},grade:{h:{h:40,s:8,l:0}},grain:8,grainSize:15,vignette:-8} },
  { id: 'master_adams', cat: 'master', name: '安瑟・亞當斯風', d: 'Ansel Adams · 全階調黑白、天空壓暗', p: {contrast:30,highlights:-21,shadows:16,whites:18,blacks:-18,clarity:20,texture:10,dehaze:4,curves:{rgb:[[0,0],[0.157,0.11],[0.502,0.502],[0.843,0.902],[1,1]]},bw:true,bwmix:[40,25,10,-15,-35,-50,-20,0]} },
  { id: 'master_hcb', cat: 'master', name: '布列松風', d: 'Cartier-Bresson · 經典街頭黑白', p: {contrast:15,highlights:-12,shadows:8,whites:6,blacks:-9,clarity:5,curves:{rgb:[[0,0],[0.251,0.235],[0.502,0.502],[0.753,0.776],[1,1]]},grain:30,grainSize:25,bw:true,bwmix:[10,10,5,-5,-5,-10,0,0]} },
  { id: 'master_lindbergh', cat: 'master', name: '林德伯格風', d: 'Peter Lindbergh · 電影感時尚黑白', p: {contrast:20,highlights:-15,shadows:12,whites:9,blacks:-12,clarity:10,texture:15,curves:{rgb:[[0,0.024],[0.251,0.235],[0.502,0.502],[0.753,0.784],[1,0.988]]},grain:35,grainSize:30,vignette:-15,bw:true,bwmix:[10,5,5,-10,-5,-15,0,0]} },
  { id: 'master_wes_anderson', cat: 'master', name: '魏斯・安德森風', d: 'Wes Anderson · 粉彩暖黃、童話色', p: {exposure:0.2,contrast:-5,highlights:-24,shadows:24,whites:6,blacks:6,temp:10,tint:6,vibrance:5,saturation:-5,clarity:-15,dehaze:-2,hsl:{h:[6,-4,-8,-8,4,-8,-12,8],s:[-5,-10,15,-20,-10,-20,-10,10],l:[5,10,10,5,5,10,0,5]},curves:{rgb:[[0,0.086],[0.251,0.29],[0.502,0.525],[0.753,0.784],[1,0.965]]},grade:{s:{h:190,s:13,l:0},m:{h:40,s:7,l:0},h:{h:45,s:13,l:0},balance:10},grain:15,grainSize:30,vignette:-5} },
  { id: 'master_deakins', cat: 'master', name: '狄金斯風', d: 'Roger Deakins · 自然電影感', p: {contrast:15,highlights:-24,shadows:4,whites:-6,blacks:-6,vibrance:-5,saturation:-10,hsl:{h:[0,0,0,-8,0,0,0,0],s:[0,-5,0,-15,0,-10,0,0],l:[0,5,0,0,0,0,0,0]},curves:{rgb:[[0,0.016],[0.251,0.22],[0.502,0.502],[0.753,0.776],[1,0.965]]},grade:{s:{h:190,s:8,l:0},h:{h:40,s:8,l:0}}} },
];

const clone = o => JSON.parse(JSON.stringify(o));
function defaultParams() { return clone(DEFAULTS); }

// Merge a (partial) preset into params with an amount 0..2 (1 = as designed). Geometry is never touched by presets.
// Glow settings saved before versions were recorded (no v): the first release (38ecd0f) kept mist amounts close to today's scale
// (1/8 ~ 25, 1/4 ~ 45, 1/2 ~ 75, with a low Range); the second (32a6914) stored grade x 100 (1/8 = 12.5 ... 1/2 = 50) with
// Range 90 - those are moved to the grade scale (25 per grade step). Everything else is kept as it was.
function migrateGlow(g) {
  if (!g || g.v !== undefined) return g;
  const o = Object.assign({}, g, { v: 3 });
  if ((g.style === 'diffusion' || g.style === 'blackmist') && g.amount > 0 && (g.range ?? 25) >= 80)
    o.amount = Math.round(g.amount < 12.5 ? g.amount * 2 : Math.min(100, 100 + 25 * Math.log2(g.amount / 100)));
  return o;
}
// preset.rel (an imported Lightroom preset): the tone and colour sliders are added to the photo's starting values instead of replacing
// them. Lightroom's own rendering at 0 is already the finished picture; ours gets there through the camera look's slider values
// (exposure +1.5 on a protected-highlights raw), which a preset's Exposure -0.5 must not wipe out.
const REL_KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temp', 'tint', 'vibrance', 'saturation'];
function applyPreset(base, preset, amount = 1) {
  const p = clone(base); const d = DEFAULTS;
  const lerp = (a, b) => a + (b - a) * amount;
  for (const k of ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'temp', 'tint', 'vibrance', 'saturation', 'clarity', 'dehaze', 'texture', 'fade', 'vignette', 'grain', 'sharpen', 'nrLum', 'nrColor'])
    if (k in preset) p[k] = preset.rel && REL_KEYS.includes(k) ? Math.max(k === 'exposure' ? -5 : -100, Math.min(k === 'exposure' ? 5 : 100, Math.round((base[k] + (preset[k] - d[k]) * amount) * 100) / 100)) : lerp(d[k], preset[k]);
  for (const k of ['vigMid', 'vigFeather', 'vigRound', 'vigHi', 'grainSize', 'grainRough', 'sharpenRadius']) if (k in preset) p[k] = preset[k];
  if (preset.pcurve) { p.pcurve = Object.assign({}, d.pcurve, preset.pcurve); for (const k of ['hi', 'li', 'da', 'sh']) p.pcurve[k] = Math.round(lerp(0, preset.pcurve[k] || 0)); }
  if (preset.calib) { p.calib = {}; for (const k of Object.keys(d.calib)) p.calib[k] = Math.round(lerp(0, preset.calib[k] || 0)); }
  if ('bw' in preset) p.bw = preset.bw;
  if (preset.film) p.film = { id: preset.film.id, amount: Math.round(lerp(0, preset.film.amount ?? 100)) };
  if (preset.bwmix) p.bwmix = preset.bwmix.map((v, i) => lerp(0, v));
  if (preset.glow) { const g = migrateGlow(preset.glow); p.glow = Object.assign({}, d.glow, g, { amount: Math.round(lerp(0, g.amount || 0)) }); }
  if (preset.hsl) for (const c of ['h', 's', 'l']) if (preset.hsl[c]) p.hsl[c] = preset.hsl[c].map((v, i) => preset.rel ? Math.max(-100, Math.min(100, Math.round(base.hsl[c][i] + v * amount))) : lerp(0, v));
  if (preset.grade) { for (const r of ['s', 'm', 'h', 'g']) if (preset.grade[r]) p.grade[r] = { h: preset.grade[r].h || 0, s: lerp(0, preset.grade[r].s || 0), l: lerp(0, preset.grade[r].l || 0) }; if ('balance' in preset.grade) p.grade.balance = lerp(0, preset.grade.balance); }
  if (preset.curves) for (const c of ['rgb', 'r', 'g', 'b']) if (preset.curves[c]) {
    if (amount === 1) p.curves[c] = clone(preset.curves[c]);
    else { const L = curveLUT(preset.curves[c], 17); p.curves[c] = Array.from({ length: 17 }, (_, i) => [i / 16, Math.min(1, Math.max(0, lerp(i / 16, L[i])))]); }
  }
  return p;
}
// Extract the non-geometry, non-default parts of params as a preset body
function paramsToPreset(p) {
  const out = {}; const d = DEFAULTS;
  for (const k of Object.keys(d)) {
    if (k === 'geo' || k === 'masks' || k === 'lens') continue;
    if (JSON.stringify(p[k]) !== JSON.stringify(d[k])) out[k] = clone(p[k]);
  }
  return out;
}
