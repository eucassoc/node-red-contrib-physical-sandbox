/**
 * What the pane says, in Japanese (案内文調, as PS.com's screens) and in English. The pane shows one
 * of them, the language of Node-RED's editor (see lang below). Interpolation is named: {n}.
 */
export const WORDS = {
  // the background
  background: { ja: '背景', en: 'Background' },
  chooseBackground: { ja: '録画・写真を開く', en: 'Open a recording or photo' },
  backgroundHint: { ja: '映像（画像か動画）を選択してください。このパソコンの中だけに置かれ、PS.com には送られません', en: 'Choose a still or a video. It stays on this computer and is never sent to PS.com' },
  backgroundSent: { ja: '背景を {name} にしました', en: 'The background is now {name}' },
  backgroundLost: { ja: '背景の映像を取得できませんでした', en: 'The background could not be fetched' },
  // this computer's camera as the background (PS.com 「カメラを使う」, 2026-12-12)
  openCamera: { ja: 'カメラを使う', en: 'Use a camera' },
  cameraHint: { ja: 'このパソコンにつないだカメラの映像を背景にします。映像は PS.com には送られません。この Node-RED に送られるのも、「この映像をフローに流す」を押している間だけです。「エージェントに映像を渡す」を入れている間は、エージェント（とその AI の会社）にも渡ります', en: 'A camera connected to this computer as the background. The picture is never sent to PS.com, and goes to this Node-RED only while "Send this picture to the flow" is pressed. While "Give the agent the picture" is on, it also goes to the agent (and its AI company)' },
  // the same, where the pane is not Node-RED's (psbx's stage): there is no flow to send the picture to
  cameraHintAlone: { ja: 'このパソコンにつないだカメラの映像を背景にします。映像はこのパソコンの中だけで使われ、PS.com には送られません。「エージェントに映像を渡す」を入れている間は、エージェント（とその AI の会社）にも渡ります', en: 'A camera connected to this computer as the background. The picture is used on this computer only and is never sent to PS.com. While "Give the agent the picture" is on, it also goes to the agent (and its AI company)' },
  camera: { ja: 'カメラ', en: 'Camera' },
  cameraN: { ja: 'カメラ {n}', en: 'Camera {n}' },
  cameraShown: { ja: 'カメラの映像を背景にしました', en: 'The camera is now the background' },
  cameraDenied: { ja: 'カメラを使えませんでした。ブラウザでカメラの使用を許可するか、録画・写真を選択してください', en: 'The camera could not be used. Allow the camera in the browser, or choose a recording or photo' },
  cameraMissing: { ja: 'このブラウザではカメラを使えません（Node-RED を localhost か https で開いてください）。録画・写真を選択してください', en: 'This browser cannot use a camera here (open Node-RED on localhost or over https). Choose a recording or photo' },
  // the pane's picture into the flow (the ps frames node, 2026-12-12; PS.com 「この絵を配る」)
  feed: { ja: 'この映像をフローに流す', en: 'Send this picture to the flow' },
  feedHint: { ja: 'この画面の映像（背景とロボット。カメラの映像も含みます）を、押している間、この Node-RED の ps frames ノードに JPEG で流します。ほかには送られません。もう一度押すと止まります', en: 'While pressed, this screen\'s picture (the background and the robots, a camera\'s too) goes as JPEG to the ps frames nodes of this Node-RED only. Press again to stop' },
  feedOn: { ja: 'フローに流しています', en: 'Sending to the flow' },
  // 「エージェントに映像を渡す」 after 映像配信 (agent-frames-ui.ts, 2026-12-15; was the ps account node's switch; PS.com 「コマを渡す」)
  agentFrames: { ja: 'エージェントに映像を渡す', en: 'Give the agent the picture' },
  agentFramesHint: { ja: 'オンの間、MCP でつないだエージェントがこの画面の映像（背景の写真・動画・カメラの映像を含みます）を取得できます。映像はエージェントを通じて、そのエージェントの AI の会社にも渡ります。PS.com には送られません。既定はオフです', en: 'While on, the agent connected over MCP can take this screen\'s picture (the background photo, video or camera included). Through the agent it also goes to the agent\'s AI company. It is never sent to PS.com. Off by default' },
  agentFramesOn: { ja: 'エージェントが映像を取得できるようにしました', en: 'The agent can now take the picture' },
  agentFramesOff: { ja: 'エージェントに映像を渡すのをやめました', en: 'The agent no longer gets the picture' },
  // a video's playback (PS.com #video-playback)
  play: { ja: '再生', en: 'Play' },
  pause: { ja: '一時停止', en: 'Pause' },
  seek: { ja: '位置', en: 'Position' },
  // a public background by latitude and longitude (PS.com geo-background.js)
  geoLabel: { ja: '住所や緯度経度で背景を表示', en: 'Show a background by address or latitude and longitude' },
  geoShow: { ja: '表示', en: 'Show' },
  geoAskLabel: { ja: '住所、または「緯度, 経度」', en: 'An address, or "latitude, longitude"' },
  geoOff: { ja: '背景を外す', en: 'Remove the background' },
  backgroundNone: { ja: '背景は選択されていません', en: 'No background is chosen' },
  geoHint: { ja: '住所、または「42.65132, 143.18545」の形の緯度経度を入力してください。住所の位置は、このブラウザが Geolonia の住所データ（デジタル庁のアドレス・ベース・レジストリをもとに作成）から直接調べます。Geolonia には都道府県・市区町村と、どの町・字かが伝わり、番地や号は送られません。番・号まで見つからないときは、入力した住所を国土地理院の住所検索にも送ります。国土地理院と国土交通省 PLATEAU の公開データを、このブラウザが提供元から直接取得して表示します。PS.com に保存した記録には、この場所（緯度経度）が入ります（住所は入りません）', en: 'Enter an address, or the latitude and longitude as "42.65132, 143.18545". This browser looks the address up itself in the address data of Geolonia (made from the Address Base Registry of the Digital Agency): Geolonia learns the prefecture, the municipality and which town, never the lot or house numbers. When that finds no block or house, the address as typed also goes to the address search of GSI. This browser fetches the open data of GSI and MLIT PLATEAU straight from them. A recording saved to PS.com carries this place (its latitude and longitude, not the address)' },
  // how fine the place found for an address is (src/pane/address-search.ts)
  geoFoundGo: { ja: '「{title}」の位置を、号までの精度で見つけました', en: 'Found “{title}”, to the house number' },
  geoFoundBan: { ja: '「{title}」の位置を、番（街区）までの精度で見つけました', en: 'Found “{title}”, to the block (ban)' },
  geoFoundChiban: { ja: '「{title}」の位置を、地番までの精度で見つけました', en: 'Found “{title}”, to the land lot number (chiban)' },
  geoFoundTown: { ja: '「{title}」の位置を、町・字までの精度で見つけました', en: 'Found “{title}”, to the town or aza' },
  geoFoundTownNoNumber: { ja: '「{title}」の位置を、町・字までの精度で見つけました（番地・号の位置は公開データにありませんでした）', en: 'Found “{title}”, to the town or aza only (the open data has no place for the numbers)' },
  geoFoundCity: { ja: '「{title}」の位置を、市区町村までの精度で見つけました（町・字は見つかりませんでした）', en: 'Found “{title}”, to the municipality only (the town was not found)' },
  geoFoundGsi: { ja: '国土地理院の住所検索で「{title}」を見つけました（精度はこの名前のとおりです）', en: 'The address search of GSI found “{title}” (as fine as this name)' },
  addressCredit: { ja: '住所の位置の出典: 「アドレス・ベース・レジストリ」（デジタル庁）をもとに株式会社 Geolonia が作成したデータ（CC BY 4.0）を加工して作成', en: 'Address places: data made by Geolonia Inc. from the Address Base Registry (Digital Agency), CC BY 4.0, processed' },
  addressCreditChiban: { ja: '地番の位置は登記所備付地図データ（法務省）に由来します', en: 'Land lot places come from the registry office maps (Ministry of Justice)' },
  addressCreditGsi: { ja: '住所の位置の出典: 国土地理院 住所検索', en: 'Address place: the address search of GSI' },
  geoSearching: { ja: '住所を検索しています', en: 'Searching for the address' },
  geoNotFound: { ja: 'この住所は見つかりませんでした。市町村名から入力するか、緯度と経度を入力してください', en: 'The address was not found. Try starting from the municipality, or enter the latitude and longitude' },
  geoSearchFailed: { ja: '住所を検索できませんでした。時間をおいてもう一度お試しいただくか、緯度と経度を入力してください', en: 'The address could not be searched. Please try again later, or enter the latitude and longitude' },
  geoLoading: { ja: '背景を読み込んでいます', en: 'Loading the background' },
  geoShown: { ja: '{town}の背景を表示しました。ドラッグで地面を動かし、Shift を押しながらドラッグで向きを変え、ホイールで近づきます', en: 'Showing {town}. Drag to slide the ground, Shift-drag to turn, wheel to come closer' },
  geoNoPlateau: { ja: 'この場所には PLATEAU の建物や道路のデータがありません。航空写真の地面だけを表示しました', en: 'PLATEAU has no buildings or roads for this place. Only the aerial photo ground is shown' },
  geoNoTown: { ja: 'この場所の市町村が分かりません。航空写真の地面だけを表示します（日本の外や海の上では表示されません）', en: 'The municipality of this place is not known. Only the aerial photo ground is shown (nothing outside Japan or at sea)' },
  geoLookupFailed: { ja: '建物や道路のデータを取得できませんでした。航空写真の地面だけを表示します。時間をおいて、もう一度お試しください', en: 'The buildings and roads could not be fetched. Only the aerial photo ground is shown. Please try again later' },
  creditLead: { ja: '出典: ', en: 'Source: ' },
  creditGsi: { ja: '地理院タイル（国土地理院）', en: 'GSI Tiles (Geospatial Information Authority of Japan)' },
  creditPlateau: { ja: '国土交通省 PLATEAU', en: 'MLIT PLATEAU' },
  creditTail: { ja: ' を加工して作成', en: ', processed' },

  // the floor
  decideFloor: { ja: '床を決定', en: 'Decide the floor' },
  // On a picture, PS.com's words (fixed.title); on a 3D background 床を決定 (bg3d.floor)
  specifyFloor: { ja: '床を指定する', en: 'Specify the floor' },
  cornerNext: { ja: '映像の上で床の角 {n} をクリックしてください（1→2→3→4 の順に時計回り）', en: 'Click floor corner {n} on the picture (1→2→3→4, clockwise)' },
  lengthsHint: { ja: '角 1→2 と角 2→3 の長さ（m）を入力して「決定」を押してください', en: 'Enter the lengths of edges 1→2 and 2→3 (m), then press Decide' },
  edge12: { ja: '角 1→2（m）', en: 'Edge 1→2 (m)' },
  edge23: { ja: '角 2→3（m）', en: 'Edge 2→3 (m)' },
  decide: { ja: '決定', en: 'Decide' },
  startOver: { ja: '最初から指定する', en: 'Start over' },
  cancel: { ja: 'やめる', en: 'Cancel' },
  deciding: { ja: '床を求めています…', en: 'Solving the floor…' },
  floorDecided: { ja: '床を決定しました（{a} × {b} m）', en: 'The floor is decided ({a} × {b} m)' },
  needPicture: { ja: '先に背景を選択してください', en: 'Choose a background first' },
  // 床を表示 (PS.com video.grid), and the line-up by eye (PS.com video-view.js, video.handle*, video.zoom*)
  showFloor: { ja: '床を表示', en: 'Show floor' },
  otherWays: { ja: 'ほかの方法', en: 'Other ways' },
  byEye: { ja: '目で合わせる', en: 'Line up by eye' },
  handlePitch: { ja: '見下ろし', en: 'Look down' },
  handleRoll: { ja: '傾き', en: 'Tilt' },
  handleHeight: { ja: '高さ', en: 'Height' },
  handleTurn: { ja: '回転', en: 'Turn' },
  handleDone: { ja: '決定', en: 'Done' },
  zoomIn: { ja: '拡大', en: 'Zoom in' },
  zoomOut: { ja: '縮小', en: 'Zoom out' },
  handlesHint: { ja: '床の枠をドラッグして映像の床に重ね、「決定」を押してください。見下ろし・傾き・高さはアイコンを上下にドラッグし、回転のアイコンはクリックすると 90 度回ります', en: 'Drag the floor frame onto the floor in the picture, then press Done. Drag the Look down, Tilt and Height icons up or down; click Turn for a quarter turn' },
  handlesHintTouch: { ja: '床の枠を指でドラッグして映像の床に重ね、「決定」を押してください。2 本指で拡大・縮小します', en: 'Drag the floor frame onto the floor in the picture with a finger, then press Done. Pinch to zoom' },
  // the fixed points (基準点; PS.com fixed-points-view.js, fixed.*, lineup.*, anchor.*, depth.*). PS.com's words, except
  // where they use 直す or 決まる, which this package does not (指定し直す → もう一度指定する, as the hub's words do)
  fixedRedo: { ja: '床をもう一度指定する', en: 'Specify the floor again' },
  fixedShowPoints: { ja: '基準点を表示', en: 'Show fixed points' },
  fixedHidePoints: { ja: '基準点を隠す', en: 'Hide fixed points' },
  fixedOffFloor: { ja: '床の上を指定してください', en: 'Specify a point on the floor' },
  fixedCheckFloor: { ja: '床（薄い四角）が地面に合っていれば「決定」を、ずれていれば床の角（橙の四角）をつかんで動かしてください', en: 'If the floor (the faint square) sits on the ground, press Decide; if not, drag the floor’s corners (orange squares) to fix it' },
  fixedCollinear: { ja: '点が一直線に並んでいます。離れた点を足してください', en: 'The points are in a straight line. Add points that are further apart' },
  fixedTooClose: { ja: '基準点 {a} と {b} が近すぎます（{cm} cm 未満）。どちらかを離れた物にしてください', en: 'Fixed points {a} and {b} are too close (under {cm} cm). Move one of them to a farther object.' },
  fixedLegend: { ja: '橙の四角は床の角、水色の丸は動かない物（基準点）です。どちらもつかんで動かせます', en: 'Orange squares are the floor’s corners; aqua circles are fixed objects (fixed points). Drag either to move it' },
  fixedLegendFloor: { ja: '橙の四角は床の角です。つかんで動かせます', en: 'Orange squares are the floor’s corners. Drag one to move it' },
  fixedMoveHint: { ja: '基準点 {n} を動かします。正しい場所をクリックしてください（丸をもう一度押すとやめます）', en: 'Moving fixed point {n}: click where it belongs (press the circle again to stop)' },
  fixedCornerMoveHint: { ja: '床の角 {n} を動かします。正しい場所をクリックしてください（四角をもう一度押すとやめます）', en: 'Moving floor corner {n}: click where it belongs (press the square again to stop)' },
  fixedCornerRefused: { ja: 'その位置では床の角から画角を求められません。角は元の位置のままです', en: 'The floor corners there do not fix the camera. The corner stays where it was' },
  fixedSaveFailed: { ja: '場所の情報をサーバに保存できませんでした。この PC の中では続けて使えます', en: 'The place could not be saved to the server. It can still be used on this PC' },
  fixedRaise: { ja: 'この点の真上に高さを足す', en: 'Add a height straight above this point' },
  fixedHeightM: { ja: '高さ（m）', en: 'Height (m)' },
  anchorPickN: { ja: '動かない物が床に接している所を選んでください（{n}/4）。柱の足元・機械の脚・棚の脚など。点を右クリックすると、その真上に高さを足せます', en: 'Click where a fixed object meets the floor ({n}/4): a column’s foot, a machine’s or shelf’s leg. Right-click a point to add a height straight above it.' },
  anchorNotFound: { ja: '基準点 {n} が映像に見つかりません。クリックで指定してください', en: 'Fixed point {n} was not found in the video. Click to specify it' },
  lineupEye: { ja: '目合わせ。残差は追跡時のみ', en: 'Lined up by eye. A residual is only given when tracking' },
  lineupTracked: { ja: '基準点で合わせ。残差 ±{cm} cm', en: 'Lined up on fixed points. Residual ±{cm} cm' },
  lineupCameraInfo: { ja: '較正済みのカメラ。残差 ±{cm} cm', en: 'Calibrated camera. Residual ±{cm} cm' },
  lineupMoved: { ja: 'カメラが動きました。基準点からもう一度合わせました', en: 'The camera moved. Lined up again from the fixed points' },
  lineupLost: { ja: '基準点を見失いました。カメラの向きを確かめて、基準点をもう一度指定してください', en: 'The fixed points were lost. Check the camera’s direction and specify the fixed points again' },
  lineupNoPatches: { ja: '基準点の映像がこの PC にありません。追跡はしません', en: 'This PC does not have the images of the fixed points. Tracking is off' },
  lineupFirstDay: { ja: '基準点で合わせ。残差は次回の照合から', en: 'Lined up on the fixed points. The residual comes from the next match.' },
  lineupCorners: { ja: '床の四隅で合わせました', en: 'Lined up on the four corners of the floor' },
  depthYes: { ja: '奥行きあり: 干渉・届く範囲を自動で判定できます（{source}）', en: 'With depth: interference and reach can be judged automatically ({source})' },
  depthNo: { ja: '奥行きなし: 切り抜きと、目での確認まで。干渉・届く範囲は判定できません', en: 'No depth: cut-outs and a check by eye only. Interference and reach cannot be judged' },
  badLength: { ja: '長さは 0 より大きい数（m）で入力してください', en: 'Enter each length as a number above 0 (m)' },
  openSplat: { ja: '3DGS（.ply・.spz）を開く', en: 'Open a 3DGS (.ply, .spz)' },
  openSplatCollision: { ja: '3DGS の当たりの形（.collision.glb）を開く', en: 'Open a 3DGS collision mesh (.collision.glb)' },
  collisionHint: { ja: '当たりの形は、PlayCanvas の splat-transform で作ります（npx @playcanvas/splat-transform room.spz --collision-mesh room.voxel.json。GPU が要ります）。開くと、ロボットとの当たりを調べ、台の上に置けるようになります', en: 'Make a collision mesh with PlayCanvas splat-transform (npx @playcanvas/splat-transform room.spz --collision-mesh room.voxel.json; it needs a GPU). With it, robots are checked for hits and can be put on table tops' },
  collisionNeedsSplat: { ja: '先に 3DGS の背景を開いてください', en: 'Open a 3DGS background first' },
  notCollisionMesh: { ja: '.collision.glb（glTF のバイナリ）を選んでください', en: 'Choose a .collision.glb (binary glTF)' },
  collisionMismatch: { ja: 'この当たりの形は、開いている 3DGS と合いません。splat-transform でこの 3DGS から作った物を選んでください', en: 'This collision mesh does not match the 3DGS that is open. Choose one splat-transform made from this 3DGS' },
  collisionOpened: { ja: '当たりの形を開きました（三角形 {n} 個）', en: 'Collision mesh opened ({n} triangles)' },
  openUsd: { ja: 'USD（.usd・.usda・.usdc・.usdz）を開く', en: 'Open a USD (.usd, .usda, .usdc, .usdz)' },
  splatHint: { ja: '大きな .ply は、.spz に変換すると小さくなり、早く開けます。ファイルはこのパソコンの中だけに置かれ、PS.com には送られません（1 GB まで）', en: 'A large .ply opens faster once converted to .spz, which is much smaller. The file stays on this computer and is never sent to PS.com (1 GB at most)' },
  missedBackground: { ja: 'そこには背景がありません。床の上をクリックしてください', en: 'There is no background there. Click on the floor' },

  // robots
  robotsOffline: { ja: 'PS.com に接続できないため、このパソコンにあるロボットだけを表示しています', en: 'PS.com cannot be reached: only the robots on this computer are listed' },
  robotsNone: { ja: '置けるロボットがありません', en: 'No robots to place' },
  offFloor: { ja: '床の上に置いてください', en: 'Drop it on the floor' },
  notLevel: { ja: 'ここには置けません。床や台の上など、水平な面を指してください', en: 'This is not somewhere to place it. Point at the floor or a level surface such as a table top' },
  remove: { ja: '取り除く', en: 'Remove' },
  replace: { ja: '置き直す', en: 'Re-place' },
  moveTo: { ja: '移動', en: 'Move' },
  removePlaced: { ja: '削除', en: 'Delete' },
  // 色… (2e, 2026-12-14): the picked robot plain, in its product's colours, or in one colour
  colourMenu: { ja: '色…', en: 'Colour…' },
  colourNone: { ja: '色なし', en: 'No colour' },
  // 色あり (design §14): the product's own colours from its bundle, or why they cannot be shown
  colourProduct: { ja: '色あり', en: 'Product colours' },
  unsizedItems: { ja: '大きさの書かれていない物（{n} 個: {ids}）は表示していません。保存すると書かれていたとおりに残ります', en: 'Things with no size ({n}: {ids}) are not shown. Saved, they are kept as written' },
  colourNoProduct: { ja: 'この製品には配色のデータがありません', en: 'This product has no colour data' },
  // PS.com video.picked / video.pickedStill / video.moving (2026-12-13: sending is 「移動」's; a click away from the robots lets go)
  picked: { ja: '「移動」で行き先を指定、「置き直す」で置き場所を変えます。← → で向きを変えます。ロボットのない所をクリックすると選択を外します', en: 'Move sends it somewhere, Re-place puts it somewhere else. ← → turn it. Click away from the robots to let go' },
  pickedStill: { ja: '「置き直す」で置き場所を変えます。← → で向きを変えます。ロボットのない所をクリックすると選択を外します', en: 'Re-place puts it somewhere else. ← → turn it. Click away from the robots to let go' },
  moving: { ja: '床をクリックすると、そこへ動きます（Esc・右クリック・ロボットをもう一度クリックでやめる）', en: 'Click the floor to move it there (Esc, a right-click or a click on the robot again to stop)' },
  replaceHint: { ja: '置く場所をクリックしてください（Esc でやめる）', en: 'Click where it goes (Esc to cancel)' },
  replaced: { ja: '{name} を動かしました（地面からの高さはそのまま、ID は変わりません）', en: 'Moved {name} (same height above the ground, same id)' },
  notDrawn: { ja: '{product} を読み込めませんでした', en: '{product} could not be loaded' },
  clickFloor: { ja: '床をクリックすると、そこに置きます（Esc でやめる）', en: 'Click the floor to place it there (Esc to cancel)' },
  placePrompt: { ja: '配置…', en: 'Place…' },
  placeBackToLists: { ja: '← リスト', en: '← Lists' },
  // 配置's lists (2026-12-14, PS.com stage-lists.js): the account's PS.com lists, then the pane's own two
  listDefault: { ja: '公式の機器と物', en: 'Official machines and objects' },
  listRecords: { ja: '記録で使った物', en: 'Used in my records' },
  listLocal: { ja: 'このパソコンのフォルダ', en: 'Folders on this computer' },
  listUnreadable: { ja: 'リストを読めませんでした', en: 'The list could not be read' },
  place: { ja: '配置', en: 'Place' },
  devices: { ja: '配置済み', en: 'Placed' },
  devicesPrompt: { ja: '配置済み…', en: 'Placed…' },
  devicesNone: { ja: '配置済みの物はありません', en: 'Nothing is placed' },
  howTo: { ja: 'ロボットをクリックして選びます。動かすときは「移動」、置くときは上の「配置」から選びます。右クリックか Esc でキャンセル', en: 'Click a robot to select it. To send it somewhere, choose Move; to add one, choose it under Place above. Right-click or Esc cancels' },
  defaultMotion: { ja: '既定の走り方（未登録）で動かしています', en: 'Driving on the default motion (not registered)' },
  gotoPlaying: { ja: '再生中は、床をクリックしてロボットを動かせません。再生を停止してから操作してください', en: 'A robot cannot be sent while a record plays. Stop the playback first' },
  // the 配置 filter and the catalog's categories (PS.com place.filter, catalog.category.*)
  categoryArm: { ja: 'アーム', en: 'Arm' },
  categoryMobile: { ja: '移動ロボット', en: 'Mobile robot' },
  categoryHumanoid: { ja: 'ヒューマノイド', en: 'Humanoid' },
  categoryQuadruped: { ja: '四足ロボット', en: 'Quadruped' },
  categoryDrone: { ja: 'ドローン', en: 'Drone' },
  categoryEndEffector: { ja: 'エンドエフェクタ', en: 'End effector' },
  categoryVehicle: { ja: '車両', en: 'Vehicle' },
  categoryFixture: { ja: '固定物', en: 'Fixed thing' },
  categoryFigure: { ja: '人形', en: 'Figure' },
  // a drive's corners and its path on the stage (PS.com path.cannotTurn); the paths are always drawn (2026-12-14)
  cannotTurn: { ja: 'この角は曲がれません（{n} か所）', en: 'It cannot take this corner ({n} places)' },
  /** Between two sentences said together (PS.com punct.sentenceSep). */
  sentenceSep: { ja: '。', en: '. ' },
  // where a robot of the list comes from (src/core/machines.ts MachineSource)
  sourceCatalog: { ja: 'PS.com のカタログ', en: 'PS.com catalog' },
  sourceCache: { ja: 'このパソコンに保存済み', en: 'Saved on this computer' },
  sourceLocal: { ja: 'このパソコンのフォルダ', en: 'Folder on this computer' },

  // playback
  saveSignIn: { ja: 'PS.com に保存するには、帯の最後の「PS.com ログイン」でログインしてください。ログインするまでは、このパソコンに「PS.com 未保存」として残ります', en: 'To save to PS.com, sign in with "Sign in to PS.com" at the end of the bar. Until then a save is kept on this computer as not saved to PS.com' },
  playing: { ja: '再生中: {source}（{d} 秒）', en: 'Playing {source} ({d} s)' },
  // a host that opens records itself (psbx's stage: the hub's status says `can.open`); the words of the two boxes are PS.com's
  saveSignInPsbx: { ja: 'PS.com に保存するには、ターミナルで psbx login を実行してください。ログインするまでは、このパソコンに「PS.com 未保存」として残ります', en: 'To save to PS.com, run psbx login in a terminal. Until then a save is kept on this computer as not saved to PS.com' },
  openRecord: { ja: 'ファイルから開く', en: 'Open a file' },
  sendTitle: { ja: 'ステージに送信', en: 'Send to the stage' },
  sendPosition: { ja: '位置', en: 'Position' },
  sendMotion: { ja: '動き', en: 'Motion' },
  sendHint: { ja: '「位置」を外すと、置いてあるロボットは置いた場所のまま、記録の動きをします。', en: 'With Position off, the robots standing keep their places and move as the recording\'s did.' },
  sendNothing: { ja: '「位置」か「動き」を選んでください', en: 'Choose Position or Motion' },
  sendUnmatched: { ja: '置かれていないロボットの動きは送っていません（{names}）', en: 'The motion of robots that are not placed was not sent ({names})' },
  openedPlaying: { ja: '{file} を開きました', en: 'Opened {file}' },
  openNotRecord: { ja: '{file} は記録として開けませんでした', en: '{file} could not be opened as a record' },
  stopPlaying: { ja: '停止', en: 'Stop' },
  // a record of PS.com by its name, and the signed-in person's own (a host that opens them itself: `status.can.pscom`)
  // 記録 ▾'s rows, as PS.com's (2026-12-14): each unfolds its field under it
  myCatalog: { ja: 'マイカタログ', en: 'My catalog' },
  ownNone: { ja: 'PS.com に保存した自分の記録が、ここに並びます（PS.com へのログインが要ります）', en: 'Your records saved on PS.com are listed here (signed in to PS.com)' },
  // PS.com's public records, a row of its own (2026-12-15, the owner): found by a name, or opened by handle/name
  publicRecords: { ja: 'PS.com の公開記録', en: 'PS.com public records' },
  publicPlaceholder: { ja: '名前 または handle/name', en: 'Name or handle/name' },
  ownPlaceholder: { ja: '自分の記録を名前で探す', en: 'Find one of my records by name' },
  suggestNone: { ja: '見つかりません', en: 'Nothing found' },
  publicLine: { ja: '{title}（{ref}・バージョン {version}・{date}）', en: '{title} ({ref}, version {version}, {date})' },
  publicOffline: { ja: 'PS.com につながらないため、探せませんでした', en: 'PS.com could not be reached, so nothing was looked for' },
  // What only psbx and Node-RED have, folded in 記録 ▾'s last row
  // 「PS.com ログイン」 at the end of the bar (login-ui.ts; psbx login's words for where the code goes)
  login: { ja: 'PS.com ログイン', en: 'Sign in to PS.com' },
  logout: { ja: 'PS.com ログアウト', en: 'Sign out of PS.com' },
  loginAs: { ja: '@{handle} でログインしています', en: 'Signed in as @{handle}' },
  loginCode: { ja: '{url} を開いて PS.com にログインし、右上のアイコンから「VR ゴーグルをつなぐ」を選んで、コード {code} を入れ「許可」を押してください', en: 'Open {url} and sign in to PS.com, choose "Connect a VR headset" from the icon at the top right, enter the code {code} and press "Allow"' },
  loginDone: { ja: 'PS.com に @{handle} でログインしました', en: 'Signed in to PS.com as @{handle}' },
  loginExpired: { ja: 'コードの期限が切れました。もう一度「PS.com ログイン」を押してください', en: 'The code expired. Press "Sign in to PS.com" again' },
  loggedOut: { ja: 'PS.com からログアウトしました', en: 'Signed out of PS.com' },
  // 再生 after a hit paused the play (PS.com video.resume)
  playResume: { ja: '再開', en: 'Resume' },
  // 再生 with no record open (PS.com compare.openFirst's words)
  playOpenFirst: { ja: '先に記録を開いてください', en: 'Open a record first' },
  datasetRow: { ja: 'Hugging Face のデータセットを開く', en: 'Open a Hugging Face dataset' },
  ownRecordLine: { ja: '{title}（{ref}）', en: '{title} ({ref})' },
  // the episodes of the trials run into the work folder (psbx sim trial run): the words are the ps trial node's
  trialEpisodes: { ja: '試験の回を開く…', en: 'Open an episode of a trial…' },
  trialSuccess: { ja: 'できた', en: 'succeeded' },
  trialFail: { ja: 'できなかった', en: 'failed' },
  trialUnknown: { ja: '分からない', en: 'unknown' },
  episodeLine: { ja: '{trial} #{n}（{result}）', en: '{trial} #{n} ({result})' },
  episodeWhy: { ja: '{result}: {reason}', en: '{result}: {reason}' },
  playAgain: { ja: '再生', en: 'Play' },
  // what is playing, when it is not a record of PS.com or a file (src/plugin/hub.ts)
  sourceAgent: { ja: 'エージェントのメッセージ', en: 'the agent\'s messages' },
  sourceRecord: { ja: '送られた記録', en: 'a record sent to the pane' },
  sourceMqtt: { ja: 'MQTT のメッセージ', en: 'MQTT messages' },
  openedRef: { ja: '開いている記録: {ref}（バージョン {version}）', en: 'Open: {ref} (version {version})' },
  openedFile: { ja: '開いている記録: {file}', en: 'Open: {file}' },
  openedNone: { ja: '記録は開いていません', en: 'No record is open' },
  // With the stage's 現地 (2026-12-15; PS.com video.openedRef / openedName the same)
  openedRefAt: { ja: '開いている記録: {ref}（バージョン {version}、現地 {site}）', en: 'Open: {ref} (version {version}, site {site})' },
  openedFileAt: { ja: '開いている記録: {file}（現地 {site}）', en: 'Open: {file} (site {site})' },
  openedNoneAt: { ja: '記録は開いていません（現地 {site}）', en: 'No record is open (site {site})' },
  otherSiteSeen: { ja: '現地 {other} の動きは、ステージの現地 {site} と違うので映していません', en: 'Motion of site {other} is not shown: the stage\'s site is {site}' },
  // what to do on a hit (src/plugin/hub.ts collision), and the hits now
  // 衝突時, under 再生 (PS.com collision-setting.js: collision.title, .off, .notify, .stopRobot, .stopAll)
  collisionTitle: { ja: '衝突時', en: 'On a hit' },
  collisionOff: { ja: '調べない', en: 'Do not check' },
  collisionNotify: { ja: '知らせるだけ', en: 'Only tell' },
  collisionStopRobot: { ja: '当たったロボットを止める', en: 'Stop the robot that hit' },
  collisionStopAll: { ja: '全体を止める', en: 'Stop everything' },
  collisionNow: { ja: '当たり: {a} と {b}', en: 'Hit: {a} and {b}' },
  collisionStopped: { ja: '{a} は {b} に当たるので止まりました', en: '{a} stopped before hitting {b}' },
  collisionPaused: { ja: '当たったので一時停止しました', en: 'Paused: a hit' },

  // the stream and saving
  records: { ja: '記録', en: 'Record' },
  recording: { ja: '流れている動きを記録中（{n} 件）', en: 'Recording the stream ({n})' },
  clearRecording: { ja: '記録を空にする', en: 'Clear' },
  saveOver: { ja: '上書き保存', en: 'Save' },
  saveNew: { ja: '新しい記録として保存', en: 'Save as a new record' },
  nameLabel: { ja: '名前（省くと、日時とロボットの名前になります）', en: 'Name (left empty: the time and the robot)' },
  save: { ja: '保存', en: 'Save' },
  saving: { ja: '保存しています…', en: 'Saving…' },
  saved: { ja: '保存しました: {ref}（バージョン {version}）', en: 'Saved: {ref} (version {version})' },
  savedUnchanged: { ja: '変更はありません: {ref}（バージョン {version}）', en: 'Nothing changed: {ref} (version {version})' },
  savedKept: { ja: 'PS.com に保存できなかったため、このパソコンに残しました（{reason}）', en: 'Could not be saved to PS.com, kept on this computer ({reason})' },
  skipped: { ja: '{names} はどのロボットの名前でもないため、記録に入れませんでした', en: '{names} name no placed robot and were left out of the record' },
  nameSeparator: { ja: '、', en: ', ' },
  recordingFull: { ja: '記録できる上限（{n} 件）に達しました。これより後の動きは表示されますが、記録されません', en: 'The recording is full ({n}): later states are shown but not recorded' },
  exportRecord: { ja: 'エクスポート', en: 'Export' },
  exported: { ja: 'エクスポートしました: {file}', en: 'Exported: {file}' },
  unsent: { ja: 'PS.com 未保存: {name}', en: 'Not on PS.com: {name}' },
  unsentTitled: { ja: 'PS.com 未保存: {title}（{name}）', en: 'Not on PS.com: {title} ({name})' },
  // A copy naming a robot only this computer has never goes as it is (2026-12-23, growth pending 39)
  unsentLocal: { ja: '（手元のロボット {robots} を使うため、psbx push で上げてください）', en: ' (it uses the robot {robots} of this computer: upload it with psbx push)' },
  downloadUnsent: { ja: 'ダウンロード', en: 'Download' },
  downloadedUnsent: { ja: '{name} をダウンロードしました', en: '{name} was downloaded' },
  resend: { ja: '再送信する', en: 'Send again' },
  resent: { ja: '{n} 件を送信しました', en: '{n} sent' },
  removeUnsentAsk: { ja: '{name} をこのパソコンから取り除きます。PS.com には保存されていません。よろしいですか', en: 'Remove {name} from this computer? It is not on PS.com' },
  removedUnsent: { ja: '{name} を取り除きました', en: '{name} was removed' },

  // 「比べる」: two records' motions of one robot, drawn twice on the stage (src/pane/compare-ui.ts; a hub that says `can.compare`)
  compare: { ja: '比べる…', en: 'Compare…' },
  // 「比べる」 compares with the opened record only (2026-12-14): with none, this is said (PS.com's compare.openFirst)
  compareOpenFirst: { ja: '先に記録を開いてください', en: 'Open a record first' },
  compareChooseB: { ja: '比べる相手の記録（B）を選んでください', en: 'Choose the record to compare with (B)' },
  compareNotRecord: { ja: '{file} は記録（スキーマのバージョン 3）として開けませんでした', en: '{file} could not be opened as a record (schema version 3)' },
  compareNoRobot: { ja: '2 つの記録の両方に関節の動きがある、同じ種類のロボットがありません', en: 'No robot of the same product moves its joints in both records' },
  compareUsing: { ja: '{name} を比べています。ほかのロボットを比べるには、ステージで選んでから「比べる…」を押してください', en: 'Comparing {name}. To compare another robot, pick it on the stage, then press Compare…' },
  compareStarted: { ja: '{a} と {b} を比べています', en: 'Comparing {a} and {b}' },
  compareDifferentJoints: { ja: '2 つの記録でロボットの関節の名前が違うため、比べられません', en: 'The two records name different joints for the robot, so they cannot be compared' },
  compareTooLong: { ja: '記録が長すぎるため、比べられません', en: 'The records are too long to compare' },
  compareFailed: { ja: '比べられませんでした', en: 'The comparison could not be made' },
  // the other ways to give a record, each unfolding its own input: an episode of a trial, a record of PS.com (read by the hub), a dataset
  compareFromFile: { ja: 'PS の記録（.json）', en: 'PS record (.json)' },
  compareFromTrial: { ja: '試験の回', en: 'Trial episode' },
  compareFromPscom: { ja: 'マイカタログ', en: 'My catalog' },
  compareFromPublic: { ja: 'PS.com の公開記録', en: 'PS.com public records' },
  compareFromDataset: { ja: 'Hugging Face', en: 'Hugging Face' },
  // a LeRobot dataset in a folder and an Isaac Lab recording (HDF5) of this computer (PS.com's compare.wayFolder, compare.wayHdf5)
  compareFromFolder: { ja: 'LeRobot（フォルダ）', en: 'LeRobot (folder)' },
  compareFromHdf5: { ja: 'Isaac Lab（HDF5）', en: 'Isaac Lab (HDF5)' },
  compareTrialEpisodes: { ja: '試験の回を選ぶ…', en: 'Choose an episode of a trial…' },
  compareReading: { ja: '{name} を取得しています…', en: 'Fetching {name}…' },
  compareStop: { ja: '比べるのをやめる', en: 'Stop comparing' },
  compareExport: { ja: '比較を書き出す', en: 'Export the comparison' },
  compareExported: { ja: 'compare.json と compare.csv を書き出しました', en: 'Exported compare.json and compare.csv' },
  compareColour: { ja: '{label} の色', en: 'Colour of {label}' },
  compareFreeColour: { ja: '好きな色', en: 'Any colour' },
  compareTime: { ja: '時間', en: 'Time' },
  compareClock: { ja: '{t} / {d} 秒', en: '{t} / {d} s' },
  compareChart: { ja: '手先のずれの移り変わり', en: 'Tool-tip gap over time' },
  compareToolMax: { ja: '手先のずれ（最大）', en: 'Tool-tip gap (max)' },
  compareToolMean: { ja: '手先のずれ（平均）', en: 'Tool-tip gap (mean)' },
  // a robot with two or more arms: each arm's own gap ({arm}: 左腕, 右腕, or the chain's own name)
  compareArmMax: { ja: '手先のずれ・{arm}（最大）', en: 'Tool-tip gap, {arm} (max)' },
  compareArmMean: { ja: '手先のずれ・{arm}（平均）', en: 'Tool-tip gap, {arm} (mean)' },
  compareArmLeft: { ja: '左腕', en: 'Left arm' },
  compareArmRight: { ja: '右腕', en: 'Right arm' },
  compareShape: { ja: '道の形のずれ', en: 'Path shape gap' },
  compareDuration: { ja: '長さ', en: 'Duration' },
  compareJerk: { ja: 'なめらかさ（躍度）', en: 'Smoothness (jerk)' },
  compareGrasps: { ja: 'つかむ瞬間', en: 'Grasps' },
  compareGraspN: { ja: 'つかむ瞬間 {n} のずれ', en: 'Gap at grasp {n}' },
  compareJoints: { ja: '関節', en: 'Joints' },
  compareUnknown: { ja: 'まだ分からない物', en: 'Not known yet' },
  compareMetres: { ja: '{v} m', en: '{v} m' },
  compareMaxValue: { ja: '{v} m（{t} 秒の時点）', en: '{v} m (at {t} s)' },
  compareJump: { ja: 'クリックすると、この時点に移って止まります', en: 'Click to go to this time and pause' },
  compareDurationValue: { ja: 'A {a} 秒、B {b} 秒（差 {diff} 秒）', en: 'A {a} s, B {b} s (difference {diff} s)' },
  compareJerkValue: { ja: 'A {a}、B {b}（m/s³）', en: 'A {a}, B {b} (m/s³)' },
  compareGraspCounts: { ja: 'A {a} 回、B {b} 回', en: 'A {a}, B {b}' },
  compareGraspValue: { ja: '{v} m（A {a} 秒、B {b} 秒）', en: '{v} m (A at {a} s, B at {b} s)' },
  compareJointValue: { ja: '最大 {max} rad（{t} 秒の時点）、平均 {mean} rad', en: 'max {max} rad (at {t} s), mean {mean} rad' },
  compareUnknownClearance: { ja: '周りの物とのすきま', en: 'Clearance from things around' },
  compareUnknownReach: { ja: '届く範囲', en: 'Reach' },
  compareUnknownWorld: { ja: '対象物と周りの様子', en: 'The objects and the surroundings' },
  compareWhyDepth: { ja: '奥行きと対象物の情報が要ります（まだ対応していません）', en: 'Needs depth and the objects (not supported yet)' },
  compareWhyNoGripper: { ja: 'グリッパーの関節（gripper）がありません', en: 'There is no gripper joint (one named gripper)' },
  compareWhyGripStill: { ja: 'グリッパーがほとんど動いていません', en: 'The gripper hardly moved' },
  compareWhyNoGrasp: { ja: 'つかむ瞬間が見つかりませんでした（しきい値 {v}）', en: 'No grasp was found (threshold {v})' },

  // a LeRobot episode on Hugging Face, read by the page itself (src/pane/lerobot.ts): opened as a record, or compared
  datasetLabel: { ja: 'Hugging Face のデータセット', en: 'Hugging Face dataset' },
  datasetEpisode: { ja: 'エピソード', en: 'Episode' },
  datasetOpen: { ja: 'データセットを開く', en: 'Open the dataset' },
  datasetCompare: { ja: 'データセットと比べる', en: 'Compare with the dataset' },
  datasetHintOpen: { ja: 'このブラウザが huggingface.co から直接取得します。取得した動きは、再生のために記録としてこのステージに渡されるだけで、PS.com には送られません', en: 'This browser fetches it straight from huggingface.co. The motion is only handed to this stage as a record, to be played; nothing is sent to PS.com' },
  datasetHintCompare: { ja: 'このブラウザが huggingface.co から直接取得し、このページの中だけで比べます。ほかには送られません', en: 'This browser fetches it straight from huggingface.co and compares it within this page. It is sent nowhere else' },
  datasetReading: { ja: '{repo} のエピソード {n} を取得しています…', en: 'Fetching episode {n} of {repo}…' },
  datasetBadRef: { ja: 'データセットは「org/name」か「org/name#3」、または huggingface.co のアドレスで入力し、エピソードは 0 以上の整数で入力してください', en: 'Enter the dataset as "org/name", "org/name#3" or its huggingface.co address, and the episode as a whole number from 0' },
  datasetOffline: { ja: 'Hugging Face に接続できませんでした', en: 'Hugging Face could not be reached' },
  datasetNotFound: { ja: 'この名前の LeRobot のデータセットは見つかりませんでした', en: 'No LeRobot dataset of this name was found' },
  datasetNotPublic: { ja: 'このデータセットは見つからないか、公開されていません', en: 'This dataset is not there or is not public' },
  datasetVersion: { ja: 'このデータセットの形式には対応していません（LeRobot v2 と v3 に対応しています）', en: 'This dataset\'s format is not supported (LeRobot v2 and v3 are)' },
  datasetUnreadable: { ja: 'このデータセットのファイルは、対応していない書き方（圧縮の形式など）のため取得できませんでした', en: 'This dataset\'s files are written in a way that is not supported (their compression, for example)' },
  datasetUnits: { ja: 'このデータセットの値は、{product} の関節の動く範囲を大きく外れています。単位が違う可能性があるため、表示しません', en: 'The values of this dataset lie far outside the joint limits of {product}. Their units may differ, so it is not shown' },
  datasetHeld: { ja: '手・グリッパー（{names}）は、値の意味を確認できていないため動かしていません', en: 'The hand or gripper ({names}) is not moved: what its values mean has not been confirmed' },
  datasetHeldMany: { ja: '{first} ほか {n} 個', en: '{first} and {n} more' },
  datasetNoFeature: { ja: 'このデータセットには、関節の名前がついた observation.state がありません', en: 'This dataset has no observation.state with joint names' },
  datasetNoEpisode: { ja: 'エピソード {n} は、このデータセットにありません', en: 'This dataset has no episode {n}' },
  datasetBadData: { ja: 'このデータセットのファイルは、取得できないか、形が正しくありませんでした', en: 'This dataset\'s files could not be fetched or are not in the right shape' },
  datasetNoRobot: { ja: 'このデータセットのロボット（{type}）は、まだ関節の対応がありません。今対応しているロボット: {robots}', en: 'The robot of this dataset ({type}) has no joint mapping yet. Robots supported now: {robots}' },
  datasetNoLimits: { ja: '{product} の関節の動く範囲が分からないため、角度に変換できませんでした', en: 'The joint limits of {product} are not known, so the values could not be turned into angles' },
  // A LeRobot dataset in a folder and an Isaac Lab recording (HDF5) of this computer (local-data.ts): PS.com's
  // dataset.* words where they are, but 「読んで」 said as 「読み込んで」, and the hint of opening said of this stage
  folderOpen: { ja: 'LeRobot のフォルダを開く…', en: 'Open a LeRobot folder…' },
  folderPick: { ja: 'フォルダを選ぶ…', en: 'Choose a folder…' },
  folderGo: { ja: 'フォルダから開く', en: 'Open from the folder' },
  folderCompareGo: { ja: 'フォルダの記録と比べる', en: 'Compare with the folder\'s record' },
  folderFirst: { ja: '先に LeRobot のデータセットのフォルダを選んでください', en: 'Choose the folder of a LeRobot dataset first' },
  folderReading: { ja: 'フォルダ {name} のエピソード {n} を読み込んでいます…', en: 'Reading episode {n} of the folder {name}…' },
  hdf5Open: { ja: 'Isaac Lab の HDF5 を開く…', en: 'Open an Isaac Lab HDF5…' },
  hdf5Pick: { ja: 'ファイルを選ぶ…', en: 'Choose a file…' },
  hdf5Demo: { ja: 'デモ', en: 'Demo' },
  hdf5Go: { ja: 'HDF5 から開く', en: 'Open from the HDF5' },
  hdf5CompareGo: { ja: 'HDF5 の記録と比べる', en: 'Compare with the HDF5 record' },
  hdf5First: { ja: '先に Isaac Lab の HDF5 のファイルを選んでください', en: 'Choose an Isaac Lab HDF5 file first' },
  hdf5Reading: { ja: '{file} を読み込んでいます…', en: 'Reading {file}…' },
  hdf5DemoOption: { ja: '{name}（{steps} ステップ）', en: '{name} ({steps} steps)' },
  localHintOpen: { ja: 'ファイルはこのコンピュータの中で読み込みます。開いたエピソードの動きだけが、再生のために記録としてこのステージに渡され、PS.com には送られません', en: 'The files are read on this computer. Only the motion of the episode opened is handed to this stage as a record, to be played; nothing is sent to PS.com' },
  localHintCompare: { ja: 'ファイルはこのコンピュータの中で読み、このページの中だけで比べます。どこにも送られません', en: 'The files are read on this computer and compared within this page. They are sent nowhere' },
  isaacAssumed: { ja: 'サンプルの間隔は {s} 秒と仮定しています。Isaac Lab のファイルの読み方は、まだ実物のファイルで確かめていません', en: 'The time between samples is assumed to be {s} s. Reading Isaac Lab files has not yet been checked against a real one' },
  localBadEpisode: { ja: 'エピソードは 0 以上の整数で入力してください', en: 'Enter the episode as a whole number from 0' },
  localNoFolder: { ja: 'このフォルダには LeRobot のデータセット（meta/info.json）がありません', en: 'This folder has no LeRobot dataset (meta/info.json)' },
  folderInfo: { ja: 'このフォルダの meta/info.json を読み込めませんでした', en: 'The meta/info.json of this folder could not be read' },
  folderBadData: { ja: 'このフォルダのデータセットは、ファイルが足りないか、形が正しくありませんでした', en: 'The dataset in this folder is missing files or is not in the right shape' },
  folderUnreadable: { ja: 'このフォルダのファイルは、対応していない書き方（圧縮の形式など）のため読み込めませんでした', en: 'The files of this folder are written in a way that is not supported (their compression, for example)' },
  notHdf5: { ja: '{file} は HDF5 のファイルとして読み込めませんでした', en: '{file} could not be read as an HDF5 file' },
  notIsaac: { ja: 'このファイルは Isaac Lab の記録（data/demo_N）ではありません', en: 'This file is not an Isaac Lab recording (data/demo_N)' },
  isaacNoRobot: { ja: 'この記録の環境のロボットは、まだ関節の対応がありません。今対応しているのは Franka（Panda）の環境です', en: 'The robot of this recording\'s environment has no joint mapping yet. Franka (Panda) environments are supported now' },
  noDemo: { ja: 'デモ {n} は、このファイルにありません', en: 'This file has no demo {n}' },
  isaacRelative: { ja: 'このファイルには、基準の姿勢からの差（obs/joint_pos）しかなく、関節の角度（states/articulation/robot/joint_position）がないため、表示しません', en: 'This file has only offsets from a resting pose (obs/joint_pos), not the joint angles (states/articulation/robot/joint_position), so it is not shown' },
  isaacBadData: { ja: 'このデモの関節の値（joint_position）は、列の数がロボットの関節と合わないか、数ではありませんでした', en: 'The joint values (joint_position) of this demo do not have a column for each joint of the robot, or are not numbers' },
  hdf5TooLarge: { ja: '{file} は {mb} MB あり、上限の {limit} MB を超えるため開きません（HDF5 はファイル全体をメモリに読み込むため、ページが止まらないようにしています）', en: '{file} is {mb} MB, over the limit of {limit} MB, so it is not opened (an HDF5 file is read whole into memory, and this keeps the page from freezing)' },
  localFailed: { ja: 'ファイルを読み込めませんでした', en: 'The file could not be read' },

  // the pane's tabs (src/pane/pane-tabs.ts, 2026-12-15)
  paneTabs: { ja: 'ペインのタブ', en: 'Pane tabs' },
  tabN: { ja: 'タブ {n}', en: 'Tab {n}' },
  tabHint: { ja: 'クリックで表示、ダブルクリックで名前を変えます', en: 'Click to show it, double-click to rename it' },
  tabRename: { ja: 'タブの名前', en: 'Tab name' },
  tabAdd: { ja: 'タブを足す', en: 'Add a tab' },
  tabRemove: { ja: 'タブを消す', en: 'Remove the tab' },
  tabRemoveAsk: { ja: 'タブ「{name}」を消しますか？中のステージ（背景・ロボット・記録）も消えます', en: 'Remove the tab "{name}"? Its stage (background, robots, record) goes with it' },

  // signing in and the agent

  // the window
  failed: { ja: '操作できませんでした', en: 'That did not work' },
} as const;

export type WordKey = keyof typeof WORDS;
export type Lang = 'ja' | 'en';

const fill = (text: string, params: Record<string, unknown>) =>
  text.replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(params, key) ? String(params[key]) : all));

/** A language setting: `ja…` is Japanese, anything else English. */
export const langOf = (value: unknown): Lang => (typeof value === 'string' && /^ja/i.test(value) ? 'ja' : 'en');

let posted: Lang | null = null;

function stored(): string | null {
  try { return globalThis.localStorage?.getItem('editor-language') ?? null; } catch { return null; }
}

/**
 * The language of the pane: the one the editor posted (in the sidebar), else the editor's own
 * setting kept in localStorage (a window of its own, same origin), else the browser's, else English.
 */
export function lang(): Lang {
  if (posted) return posted;
  const kept = stored();
  if (kept) return langOf(kept);
  const browser = (globalThis as { navigator?: { language?: string } }).navigator?.language;
  return langOf(browser);
}

// Weakly held: a row the pane drew again is let go, and its reference is dropped every PRUNE_EVERY labels
const tracked = new Set<WeakRef<HTMLElement>>();
const PRUNE_EVERY = 200;
let madeSincePrune = 0;
const written = new WeakMap<HTMLElement, { key: WordKey; params: Record<string, unknown> }>();
const listeners = new Set<() => void>();

/** Run `fn` when the language changes (for text set once, such as a placeholder). */
export function onLang(fn: () => void): void { listeners.add(fn); }

/** Forget every `onLang` (for tests that mount the pane's parts more than once). */
export function forgetLangListeners(): void { listeners.clear(); }

/** The language the editor posted (null forgets it); every label shown is written again. */
export function setLang(value: unknown): void {
  const next = value === null || value === undefined ? null : langOf(value);
  if (next === posted) return;
  posted = next;
  if (typeof document !== 'undefined') document.documentElement.lang = lang();
  for (const ref of tracked) {
    const element = ref.deref();
    const word = element && written.get(element);
    if (!element || !word) { tracked.delete(ref); continue; }
    // Only the text node the label owns is written: a label may hold an input after it
    const node = element.firstChild;
    if (node && node.nodeType === 3) node.textContent = say(word.key, word.params);
  }
  for (const fn of listeners) fn();
}

/** The words of a key in the pane's language, filled in. */
export const say = (key: WordKey, params: Record<string, unknown> = {}): string => fill(WORDS[key][lang()], params);

/** An element showing a key's words in the pane's language (written again when the language changes). */
export function labelOf(key: WordKey, tag: string = 'span', params: Record<string, unknown> = {}): HTMLElement {
  const element = document.createElement(tag);
  element.append(say(key, params));
  tracked.add(new WeakRef(element));
  madeSincePrune += 1;
  if (madeSincePrune >= PRUNE_EVERY) {
    madeSincePrune = 0;
    for (const ref of tracked) if (!ref.deref()) tracked.delete(ref);
  }
  written.set(element, { key, params });
  return element;
}

/** A label made by labelOf shown under another key from now on (and on a language change). */
export function relabel(element: HTMLElement, key: WordKey, params: Record<string, unknown> = {}): void {
  const was = written.get(element);
  if (was && was.key === key) return;
  written.set(element, { key, params });
  const node = element.firstChild;
  if (node && node.nodeType === 3) node.textContent = say(key, params); else element.prepend(say(key, params));
  if (element.dataset.word) element.dataset.word = key;
}

/** How many labels are kept for a language change (for tests). */
export const trackedSize = (): number => tracked.size;

/** A button labelled with a key. */
export function buttonOf(key: WordKey, className = 'ps-button'): HTMLButtonElement {
  const button = labelOf(key, 'button') as HTMLButtonElement;
  button.type = 'button';
  button.className = className;
  button.dataset.word = key;
  return button;
}
