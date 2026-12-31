# RAW Editor（純瀏覽器 RAW 修圖，單一 HTML 檔）

`RawEditor.html` 一個檔案就是整個程式：RAW 解碼（LibRaw 0.22 WebAssembly 內嵌）、WebGL2 調色、JPEG 匯出全部在瀏覽器裡完成，不需要伺服器、不需要安裝、檔案不會離開裝置。

## 支援格式

LibRaw 支援的 1274 款相機都能開，實際測過：Sony ARW（A7 III）、Nikon NEF（Z 6、Z5 II 無損壓縮）、Fujifilm RAF（X-T30、X-T5，X-Trans）、Ricoh DNG（GR III）、iPhone DNG（XS 第三方 App、12 Pro 與 15 Pro Max ProRAW，含 48MP）。副檔名清單：ARW/SRF/SR2、NEF/NRW、RAF、DNG、CR2/CR3、ORF、RW2、PEF、SRW、X3F、3FR、IIQ…。

一般照片也能修：JPEG、HEIC（只有 Safari 能解）、PNG、WebP、AVIF。會依 EXIF 自動轉正並讀出拍攝資訊。這類照片的預設不套用 RAW 用的銳化與色彩降噪，所以不做調整時，匯出幾乎和原圖一樣。

**不支援**：iPhone 16 Pro 以後可選的「JPEG-XL」壓縮 ProRAW。瀏覽器版 LibRaw 沒有內含 Adobe DNG SDK，開啟時會提示改設定（「設定 > 相機 > 格式 > ProRAW 格式」選「JPEG」）。

## 線上版（手機最方便）

網址：**https://marinchen99097.github.io/raw-editor/**（GitHub Pages，從 `main` 分支根目錄自動發佈）。

用手機瀏覽器打開這個網址即可使用，iPhone 與 Android 都可以。照片只在你的手機裡處理，不會上傳。開過一次後可用「加入主畫面」，之後沒有網路也能用。

## 使用方式

### 電腦（Windows / macOS / Linux）
直接雙擊 `RawEditor.html`，用 Chrome、Edge 或 Firefox 開啟。拖曳 RAW 檔到畫面即可。

### Android 手機
1. 把 `RawEditor.html` 傳到手機（LINE、Email、USB、雲端都可以），存到「下載」。
2. 用「檔案」App 點它，選用 Chrome 開啟（或在 Chrome 網址列輸入 `file:///sdcard/Download/RawEditor.html`）。
3. 按「＋」選 RAW 檔開始修。匯出的 JPEG 會進「下載」，或用「分享 / 儲存到相簿」。

### iPhone / iPad
iOS 的「檔案」App 預覽 HTML 時**不會執行 JavaScript**，所以直接點開只會看到空白頁。可行的方式：
- **最穩**：用上面的線上版網址，Safari 開一次後「加入主畫面」，之後離線也能用。
- 或安裝一個能執行本機 HTML 的 App（例如 Documents by Readdle 的內建瀏覽器、Koder 等），用它開啟 `RawEditor.html`。

**在 iPhone 開 RAW 要用「選擇檔案」**：按「＋」後跳出的選單裡：
- **選擇檔案**：從「檔案」App 選，拿到的是原始檔，RAW（NEF、ARW、RAF、DNG、ProRAW…）都用這個。
- **照片圖庫**：Safari 一律把照片轉成 JPEG 才交給網頁，RAW 也會被轉，網頁沒辦法改變這點。修一般照片可以用它。
- 照片 App 裡的 ProRAW 要先存到「檔案」：分享時點上方「選項」打開「所有照片資料」，再選「儲存到檔案」。

48MP ProRAW 解碼時大約要用 1 GB 記憶體。如果 Safari 重新載入頁面，請關掉其他分頁，或改拍 12MP ProRAW。

## 功能

- 光線：曝光、對比、亮部、暗部、白色、黑色
- 顏色：色溫、色調、鮮豔度、飽和度、黑白與 8 色明度混合
- HSL：8 色帶各自的色相／飽和度／明度
- 曲線：RGB 與 R/G/B 分色曲線，背景顯示直方圖
- 色調分離：陰影／中間調／亮部各自的色相、飽和度、明度與平衡
- 局部調整：線性漸層、放射狀、筆刷（畫筆／橡皮擦、大小、羽化、流量），每張最多 8 個遮罩（筆刷最多 4 個）。每個遮罩可調曝光、對比、亮部、暗部、白色、黑色、色溫、色調、飽和度、清晰度、去朦朧、紋理、銳利度，並可用亮度範圍限制、反轉、停用、複製、紅色遮罩預覽（鍵盤 O）
- 光暈（「效果」面板，對應 Lightroom 2026 的 Glow）：白柔、黑柔、漫射、綻放、暈光、動態、光芒；滑桿有強度、範圍、擴散、色溫，動態／光芒另有方向與柔和度，局部遮罩可單獨調光暈強度。白柔（Pro-Mist）與黑柔（Black Pro-Mist）依實體柔焦鏡的散射模擬（參考 spektrafilm 的濾鏡模型，自行實作）：所有光都會散射（不用「範圍」），光線只重新分配、不增加；散射分佈是光暈加 r^−α 長尾，白柔光暈寬、長尾重、形成粉彩霧氣，黑柔光暈集中、長尾陡、散射較少所以黑色深；光暈外圈的冷暖用色溫調；強度 25／50／75／100 對應 1/8、1/4、1/2、1 號濾鏡（依 spektrafilm 的等級表）。漫射是 Lightroom／Orton 的作法（模糊副本加飽和、略加亮再混合，顏色變濃）。暈光模擬底片片基反射：亮光周圍的紅色版（少量綠色版）額外曝光，不從光源本身扣光。全部在 GPU 上以 7 層金字塔計算，在曝光與暗角校正之前合成，所以暗角校正、局部調整、去朦朧對散射光也一致。預設集「柔焦濾鏡」：白柔、黑柔各 1/8、1/4、1/2 與三種光暈風格
- 局部提亮（D-Lighting，「光線」最後一個滑桿）：像 Nikon 的動態 D-Lighting，依每一區的平均亮度做局部曝光，暗的區域提亮、亮的區域略壓，細節不受影響。區域亮度用 GPU 上的快速引導濾波（He et al.）在兩個尺度上計算，只輕度保留邊緣，所以被深色頭髮圍住的臉會被提亮、頭髮仍維持深色，大面積明暗交界也不會出現光暈。開啟 Nikon NEF 時依相機記錄的動態 D-Lighting 等級帶入初始值，再和曝光、白平衡一起對齊相機 JPEG。需要瀏覽器支援半浮點渲染（EXT_color_buffer_float），不支援時這個滑桿不起作用
- 鏡頭校正：自動讀取 Sony、Fujifilm 與 DNG 檔內嵌的鏡頭描述檔（扭曲、暗角、橫向色差，演算法依 darktable），可調校正量；Nikon、Canon 等沒有內嵌資料的檔案，改從內建的 lensfun 鏡頭資料庫（約 1500 支鏡頭）依 EXIF 鏡頭名稱、焦距與光圈找出扭曲、色差與暗角資料，FTZ 轉接的 F 接環鏡頭也找得到；另有手動扭曲、暗角、紅／青與藍／黃色差、去紫邊
- 鏡頭面板會列出這張照片的扭曲、色差、暗角各自用的是哪一種資料（lensfun 裡有些鏡頭只有其中幾項），沒有資料的項目停用。資料裡沒有扭曲校正時，改量出檔案裡的相機 JPEG 做了多少校正再照著做：未校正的 RAW 算繪和相機 JPEG 逐塊比對（由粗到細，正規化互相關加次像素），擬合出徑向兩項（r²、r⁴）；用已知變形量的合成 JPEG 驗證，四角誤差約 0.03%，D610 配 24-85mm 的實拍檔套用後和相機 JPEG 的四角差 0.05% 以內。相機關掉自動變形控制時量到的是零，就不校正。可在「依相機 JPEG」開關；這個功能出現之前存的調整不會自動套用（畫面幾何不變）。
- 效果：清晰度、紋理、去朦朧、褪色（霧面）、暈影、顆粒
- 細節：銳利化、明度降噪、色彩降噪
- 裁切：90° 旋轉、翻轉、拉直角度、固定長寬比、拖曳裁切框
- 預設集（懶人調色）：63 個滑桿預設，分成基本、富士底片模擬、日系、電影感、經典底片、黑白、大師風格七類，再加 18 款「膠片模擬」底片 LUT，另有「我的」放自訂預設。每張卡片都用你目前的照片即時預覽。按「管理」可以逐個或整類隱藏不想看到的預設。
  - 富士：Provia、Velvia、Astia、經典正片、經典負片、懷舊負片、Pro Neg Hi／Std、Eterna、Eterna 漂白、Reala Ace、Acros。
  - 日系：日系清新、空氣感、日系膠片、奶油肌、夏日青藍、奶茶色、霧面日系、清新綠意。
  - 電影感：懷舊電影、港風王家衛、港風暖黃、青橙電影、復古褪色、暗黑 Moody、夜景霓虹、復古暖調、冷調藍夜。
  - 底片：Portra 400、Gold 200、Ektar 100、Superia 400、Pro 400H、CineStill 800T、淡雅負片、鮮明底片。黑白：Tri-X 400、HP5 Plus、黑白經典、黑白高反差。
  - 大師風格：森山大道、何藩、濱田英明、川內倫子、植田正治、Saul Leiter、Eggleston、McCurry、Fred Herzog、Meyerowitz、Alex Webb、Ansel Adams、布列松、Lindbergh、Wes Anderson、Roger Deakins。只模仿色調與質感，構圖與題材做不成預設。
  - 膠片模擬（LUT）：Provia、Velvia、Astia、Superia、Pro 400H、經典正片風、Portra 160／400、Ektar、Gold 200、Kodachrome 64、Ektachrome 100VS、Tri-X、HP5、Delta 400、Polaroid PX-70／669、FP-100C。在你所有調整之後套用，可用「膠片強度」調整或移除，也能和滑桿預設一起用。來源與授權見 [FILM_LUTS.md](FILM_LUTS.md)。
  - 預設只是幫你把曝光、對比、HSL、曲線、色調分級等滑桿拉好，套用後每個滑桿都能再調。換別的預設會取代、不會疊加，手動調過的滑桿會保留；「強度」可調 0–150%。
  - 數值來自 GitHub 上的 Lightroom／darktable／RawTherapee 預設檔、富士官方說明、Fuji X Weekly 和中日文調色教學，換算方式與每個預設的出處見 [PRESETS.md](PRESETS.md)。都是外觀近似，不是相機實測。
- 自訂預設集可匯出／匯入 JSON
- 比這版 LibRaw 新的相機（例如 Nikon Z5 II、Z50 II，共 110 款）沒有色彩矩陣時，改用 darktable／rawspeed 的矩陣換算，避免整張褪色、膚色偏灰綠
- RAW 匯入後從相機的色調開始。Nikon Z 機身會把機內的 Picture Control／Imaging Recipe（彈性色彩配方）、動態 D-Lighting、銳利度換成 Lightroom 的滑桿數值寫進 NEF（Lightroom「原始預設 → 相機設定」讀的就是這份），本程式直接讀出來填進曝光、對比、亮部、暗部、飽和度、HSL、色調分級、清晰度、紋理、銳利化等滑桿，數值都看得到、歸零就是原始 RAW。這些數值原本是配 Adobe 的相機描述檔用的，換算倍率用相機 JPEG 校準過（對比 ×0.4、飽和度 ×1.6、HSL 明亮度 ×0.5 等）；每張照片再用內嵌 JPEG 對齊曝光、色溫、色調、亮部、白色、局部提亮與四角亮度，接著對齊膚色（HSL 紅色與橙色同一組色相／飽和度／明度調整，我們的基礎渲染膚色偏橘、偏淡；共約 2 秒），三張測試照片與相機 JPEG 的平均色差從 16–22 降到 2.3–2.9。其他相機則自動比對 RAW 檔內嵌的相機 JPEG，調好曝光、對比、亮部、暗部、白色、黑色、色溫、色調、飽和度，與鏡頭暗角；剩下的顏色差異（膚色、樹葉、天空各自的處理）用一個從這張照片算出的 3D 色彩查找表補上，顯示為「相機色彩」滑桿（0–100%），HSL 留給你自己調，數值都看得到。「重設此照片」和各區塊的「重設」會回到這個對齊後的起點；把單一滑桿歸零則是原始 RAW 的值。描述檔旁的「相機色調」可重新套用，「更多」裡可關閉
- 相機色調套用後，「光線」最上面的「相機還原了什麼」會列出每一項（曝光、明暗、白平衡、HSL、暗角、相機色彩、鏡頭扭曲）和它的來源。
- RAW 資料解不開時（機型比 LibRaw 新、不支援的壓縮、手機記憶體不足），改開檔案裡相機存的全尺寸 JPEG（依 JPEG 標記逐段掃描找出最大的一張，方向取自 RAW 的 EXIF），可以照常調整與匯出，並提示可再試一次。
- 復原／重做、按住比較原圖、雙擊比較鈕進入左右分割檢視
- 手機操作：8 個工具在底部工具列，面板可拉高／收合；按住照片看原圖、左右滑動換下一張；上下滑動面板不會動到滑桿（要左右拖才會改數值，單點也不會改），滑桿點兩下歸零、點數值可直接輸入，桌機可用方向鍵微調（Shift ×10）
- 深色與淺色（戶外）兩種外觀，在「更多」裡切換
- 多張照片底片條、複製／貼上設定、貼到全部、批次匯出
- 每張照片的編輯自動存在瀏覽器裡（IndexedDB；同一個檔再開會記得，檔名和大小相同、修改時間不同的副本也認得），也可存成同名 `.json` 一起帶走
- 「更多 → 備份全部」把所有照片的調整、快照、我的預設集和偏好設定存成一個檔，「從備份還原」在另一台裝置或資料被清掉後取回
- 開過的照片會留在 App 裡（瀏覽器的 IndexedDB，佔用和原檔一樣大的空間），下次打開直接看到；「更多」裡可以關掉、移除單張或清除全部原檔
- 每張照片另存一張調整後的預覽小圖（1600 px），原檔不在時仍看得到成果，也會跟著「備份全部」的檔案走
- 桌面 Chrome／Edge：「更多 → 開啟資料夾」開啟整個資料夾的照片，每張的調整自動寫成照片旁的同名 `.json`（iPhone Safari 不支援網頁寫入資料夾）
- 匯出：JPEG（品質可調）或 TIFF 16 位元（deflate 無損壓縮），都會寫入 EXIF（相機／鏡頭／曝光資訊），全尺寸或指定長邊

## 效能與記憶體

LibRaw 的 WebAssembly 只編譯一次，所有解碼共用。Nikon 無損壓縮 NEF（Z5 II 等）會先用內建的 JS 解碼器解開，再交給 LibRaw，結果與 LibRaw 原生解碼逐像素相同，開檔從二十多秒縮短到約 1.5 秒。編輯時用半尺寸解碼（24MP 約 1 秒），匯出時才做全尺寸解碼（24MP 約 5–10 秒、X-Trans 40MP 約 15 秒，單執行緒）。全尺寸解碼 24MP 約需 400 MB、40MP 約 700 MB 記憶體；手機建議匯出「長邊 4000 px」。

## 開發

```
node build.js   # 把 src/ 與 src/vendor/libraw.wasm 打包成 RawEditor.html
```

- `src/worker.js`：LibRaw 解碼 worker（半尺寸預覽／全尺寸匯出、內嵌 JPEG 縮圖）
- `src/shaders.js`、`src/gl.js`：WebGL2 調色管線（OkLab 色彩運算、分段匯出）
- `src/jpeg.js`：串流式 baseline JPEG 編碼器（AAN DCT）＋ EXIF
- `src/tiff.js`：串流式 16 位元 TIFF 編碼器（deflate＋水平預測）
- `src/lensmeta.js`：讀取 Sony／Fujifilm／DNG 內嵌鏡頭校正資料，以及 Nikon 寫在 NEF 裡的相機設定（XMP `crd:`）與 Picture Control 名稱（在解碼 worker 內執行）
- `src/lensfun.js`：lensfun 鏡頭資料庫（壓縮後內嵌，`tools/make_lensfun.py` 產生）
- `src/nikonfast.js`：Nikon 無損壓縮 NEF 快速解碼
- `src/app.js`：UI、幾何（旋轉／拉直／裁切）、狀態、匯出流程
- `src/tokens.css`、`src/style.css`、`src/icons.js`：RAW Editor 設計系統的 token、元件樣式與線條圖示
- `src/presets.js`、`src/curve.js`

## Lightroom 功能對照

這一版照 Lightroom 的修圖功能補齊，大部分演算法參考 [LightCraft](https://github.com/storytold/lightcraft)（MIT）：

- **光線**：描述檔（色彩、中性、鮮豔、風景、人像、單色、平淡）與強度；RAW 有類似 Lightroom 的基礎色調曲線（亮部柔和過渡）；「一鍵調色」三顆按鈕（AI 自動、相機色調、參考照片）；「AI 自動」讓 AI 修圖（在裝置上跑，不上傳；模型載入不了時改用公式調整曝光與亮暗部）。
- **白平衡**：原廠、自動、吸管（點一下應該是白或灰的地方）。
- **曲線**：區域曲線（亮部／亮調／暗調／陰影＋三個分界）加上 RGB、紅、綠、藍點曲線。
- **顏色**：HSL、點顏色（吸取顏色後單獨調整）、色調分級三區＋整體色輪與混合、相機校正（陰影色調、紅綠藍原色）。
- **效果與細節**：暈影圓度與亮部優先、顆粒粗糙度、銳利化遮色。
- **局部調整**：線性、放射狀、筆刷、天空、主體（AI）、背景（AI）、膚色（AI：找出人臉，依每張臉自己的膚色選取臉、脖子、手），可再用畫筆加入、橡皮擦減去；顏色範圍、亮度範圍；每個遮罩可調色相、降噪、色彩疊加與整體強度。
- **修復**：污點修復與仿製（自動挑選來源）、紅眼、寵物眼、自動偵測底片灰塵。
- **幾何**：變形（垂直、水平、旋轉、長寬比、縮放、位移）、Upright（自動、水平、垂直、完整）、自動拉直、限制裁切、裁切參考線、電影長寬比。
- **流程**：歷史紀錄（點一下回到那一步）、快照、選擇性貼上設定、剪裁警告（點直方圖）、向量示波器（含膚色線；在「局部」選了遮罩時只顯示該遮罩範圍的顏色）、對焦點（RAW 檔裡相機記錄的對焦框，畫成紅框；Nikon Z／即時取景、Sony、Canon）、批次匯出後一次存到相簿、PNG 16 位元匯出。

**AI 主體／背景**：第一次使用時會從網路下載 onnxruntime-web（約 1.8 MB）和 U²-Net-P 模型（約 4.6 MB），之後存在瀏覽器裡離線可用。運算全部在你的裝置上，照片不會上傳。iPhone 上單執行緒運算約 2–5 秒。沒有網路時會改用一般演算法。

**還沒有做的**：AI 降噪、超解析度、鏡頭模糊（景深）、人物部位與點選物件的 AI 遮罩、HDR／全景合併、內容感知填補、Adobe 的相機配對描述檔與鏡頭描述檔（LCP）。

## 授權

LibRaw：LGPL 2.1 / CDDL 1.0（`src/vendor/`）。WebAssembly 建置來自 @colorhythm/libraw-wasm（MIT）。本程式其餘部分 MIT。

部分修圖演算法（基礎色調、描述檔、自動調整、污點修復、紅眼、灰塵偵測、Upright、自動拉直、天空／主體遮罩）改編自 LightCraft，Copyright (c) 2026 ArtCraft Team and the LightCraft contributors，MIT License。AI 主體遮罩在使用時才下載：onnxruntime-web（MIT）與 U²-Net-P 權重（Apache-2.0，rembg 的 ONNX 匯出為 MIT），不包含在本 repo 裡。

`src/cammatrix.js` 的相機色彩矩陣取自 rawspeed（darktable）的 `data/cameras.xml`（LGPL-2.1），數值為 Adobe DNG Converter 的 ColorMatrix，以 `tools/make_cam_matrices.py` 產生。

`src/lensfun.js` 的鏡頭校正資料取自 lensfun 專案（https://lensfun.github.io/）的資料庫，依 CC BY-SA 3.0 釋出（此檔也依同一授權），以 `tools/make_lensfun.py` 產生。

膠片模擬的 LUT 資料不屬於本專案的 MIT 授權：大部分改編自 RawTherapee Film Simulation Collection，依 CC BY-SA 4.0 釋出；Gold 200 來自 t3mujinpack（MIT），經典正片風來自 FilmSim（CC0）。詳見 [FILM_LUTS.md](FILM_LUTS.md)。

## AI 修圖

「AI 自動」(光線分頁) uses the Image-Adaptive 3D LUT model (Zeng et al., TPAMI 2020, https://github.com/HuiZeng/Image-Adaptive-3DLUT, Apache-2.0; weights trained on MIT-Adobe FiveK, for personal non-commercial use). `models/ai3dlut.onnx` is the classifier exported to ONNX, `models/ai3dlut.bin` the three basis LUTs. It runs in the browser; nothing is uploaded.

## 膚色遮罩（AI）

「局部 → 遮罩 → 膚色（AI）」selects skin with MediaPipe Selfie Multiclass 256x256 (`models/selfie_multiclass.onnx`, Google, Apache-2.0, https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter; ONNX export from https://huggingface.co/senty-au/selfie_multiclass_256x256-ONNX), run on a square around each face found by YuNet; each face's own skin colour then trims the result. First use downloads the model once (16 MB, then cached for offline use); everything runs on the device.

## 去除瑕疵（AI）

「局部 → 修復 → 去除瑕疵（AI）」finds skin blemishes on faces and puts an ordinary heal spot on each (the AI only locates them; the repair is the existing heal). Faces: YuNet (`models/yunet.onnx`, OpenCV Zoo, MIT). Blemishes: the local detection U-Net of ABPN (Lei et al., CVPR 2022; Alibaba DAMO ModelScope `cv_unet_skin_retouching`, Apache-2.0), exported to ONNX after https://github.com/aoguai/skin-retouching-onnxruntime with the weights stored as float16 (`models/blemish.onnx`, 36 MB). Both run in the browser; nothing is uploaded.

## 匯入 Lightroom 預設集

「⋯ → 匯入預設集（含 Lightroom）」可以一次選多個 `.xmp`、`.lrtemplate` 或帶有設定的 `.dng`，轉成「我的預設」。檔案只當文字讀取設定值，不會執行。滑桿依 PRESETS.md 的倍率換算，色調與顏色滑桿是疊加在照片原本的起點上。無法轉換：Adobe 色彩描述檔的色彩表（Look／LookTable／RGBTable）、絕對色溫、裁切、鏡頭描述檔、銳化與降噪、局部調整。

## 看正片光源

「⋯ → 看正片光源」把螢幕當燈箱：一塊純白、其餘全黑，和修圖無關。可選底片格式（135、120 各種片幅、4×5）、拖曳移動與改大小、轉向，開啟期間螢幕保持不休眠。尺寸以 iPad 的 132 CSS px／吋換算，其他裝置可用「尺寸校正」調整。網頁無法控制螢幕亮度，要自己調到最大。
「HDR 加亮」讓白色區塊播放一段內嵌的 HDR 純白影片（HEVC Main10、BT.2020 HLG），在 HDR 螢幕（例如 iPhone Pro）上比一般白色更亮，亮度沒拉滿也會變亮；不能播放的裝置維持一般白色。
