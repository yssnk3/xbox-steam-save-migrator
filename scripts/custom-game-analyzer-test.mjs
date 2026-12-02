/**
 * 自定义游戏「安装目录 → 存档定位」分析器回归。
 *
 * 构造合成环境（假 Steam 库 + appmanifest、假 userdata、假文档目录、
 * 假 UWP 包），分别验证 Steam AppID 直查、按名扫描、UWP PFN 推断，
 * 再通过真实 API 走一遍 analyze + 添加 + 出现在扫描列表的闭环。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sxsm-custom-analyzer-'));
process.env.SXSM_DATA_DIR = path.join(tmp, 'data');
process.env.SXSM_PORT = '43299';
// 把用户目录族整体指到沙箱，让 %USERPROFILE%/%APPDATA%/%LOCALAPPDATA% 都落在里面
process.env.USERPROFILE = path.join(tmp, 'home');
process.env.APPDATA = path.join(tmp, 'home', 'AppData', 'Roaming');
process.env.LOCALAPPDATA = path.join(tmp, 'home', 'AppData', 'Local');

let failures = 0;
const ok = (l) => console.log(`  PASS  ${l}`);
const fail = (l, d = '') => { console.log(`  FAIL  ${l}${d ? ' — ' + d : ''}`); failures++; };

// ---- 合成环境 ----
const steamRoot = path.join(tmp, 'Steam');
const gameInstall = path.join(steamRoot, 'steamapps', 'common', 'My Cool Game');
fs.mkdirSync(path.join(steamRoot, 'steamapps'), { recursive: true });
fs.mkdirSync(gameInstall, { recursive: true });
fs.writeFileSync(path.join(gameInstall, 'MyCoolGame.exe'), 'exe');
fs.writeFileSync(path.join(steamRoot, 'steamapps', 'appmanifest_123456.acf'),
  '"AppState"\n{\n\t"appid"\t\t"123456"\n\t"name"\t\t"My Cool Game"\n\t"installdir"\t\t"My Cool Game"\n}\n');
const remoteDir = path.join(steamRoot, 'userdata', '777', '123456', 'remote');
fs.mkdirSync(remoteDir, { recursive: true });
fs.writeFileSync(path.join(remoteDir, 'slot1.dat'), 'save');
fs.writeFileSync(path.join(remoteDir, 'profile.bin'), 'save');

const docsSave = path.join(process.env.USERPROFILE, 'Documents', 'My Games', 'My Cool Game');
fs.mkdirSync(docsSave, { recursive: true });
fs.writeFileSync(path.join(docsSave, 'save2.sav'), 'save');

const uwpInstall = path.join(tmp, 'Install', 'TestGame');
fs.mkdirSync(uwpInstall, { recursive: true });
fs.writeFileSync(path.join(uwpInstall, 'TestGame.exe'), 'exe');
fs.writeFileSync(path.join(uwpInstall, 'AppxManifest.xml'),
  '<Package><Identity Name="Test.Game" Version="1.0.0.0" /><Properties><DisplayName>测试游戏</DisplayName></Properties><Applications><Application Id="App" Executable="TestGame.exe" /></Applications></Package>');
const pfnDir = path.join(process.env.LOCALAPPDATA, 'Packages', 'Test.Game_abc123');
const wgsDir = path.join(pfnDir, 'SystemAppData', 'wgs', '0009000000000000_x');
fs.mkdirSync(wgsDir, { recursive: true });
fs.writeFileSync(path.join(wgsDir, 'containers.index'), 'idx');

const { writeSettings } = await import('../server/settingsStore.js');
writeSettings({ paths: { steamRoot } });

const { analyzeInstallFolder } = await import('../server/customGameAnalyzer.js');

console.log('\n========== 自定义游戏存档定位分析器 ==========');

// ---- 1) Steam：AppID 直查 + 按名候选 + ACF 取名 ----
const steam = analyzeInstallFolder(gameInstall);
steam.ok ? ok('Steam 安装目录分析成功') : fail('Steam 分析失败', steam.error || '');
steam.source === 'steam' ? ok('来源识别为 Steam') : fail('来源识别', steam.source);
String(steam.name).includes('My Cool Game') ? ok(`从 appmanifest 读取游戏名「${steam.name}」`) : fail('ACF 名称', steam.name);
steam.steamAppId === '123456' ? ok('AppID 解析正确') : fail('AppID', String(steam.steamAppId));
steam.steamCandidates[0]?.rel === '%STEAM_USERDATA%\\123456\\remote'
  ? ok('userdata 候选以可持久化 rel 形式返回（跨账号解析）')
  : fail('userdata 候选', JSON.stringify(steam.steamCandidates[0]));
fs.existsSync(steam.steamCandidates[0]?.abs || '') ? ok('userdata 候选 abs 路径真实存在') : fail('abs 不存在');
steam.steamCandidates.some(c => c.abs === docsSave)
  ? ok('Documents\\My Games 按名候选命中') : fail('Documents 候选未命中', JSON.stringify(steam.steamCandidates.map(c => c.abs)));
steam.processNames.includes('MyCoolGame') ? ok('进程名取自安装目录 exe') : fail('进程名', JSON.stringify(steam.processNames));

// ---- 2) UWP：AppxManifest → PFN → wgs ----
const uwp = analyzeInstallFolder(uwpInstall);
uwp.source === 'uwp' ? ok('来源识别为 UWP') : fail('UWP 来源', uwp.source);
uwp.xboxPackageName === 'Test.Game_abc123' ? ok('PFN 由 Identity 前缀离线推断') : fail('PFN', String(uwp.xboxPackageName));
uwp.xboxCandidates[0]?.wgsPath === wgsDir ? ok('wgs 路径定位正确') : fail('wgs 路径', JSON.stringify(uwp.xboxCandidates));
uwp.name === '测试游戏' ? ok('DisplayName 读取成功') : fail('DisplayName', uwp.name);
uwp.processNames.includes('TestGame') ? ok('UWP 可执行文件并入进程名') : fail('UWP 进程名', JSON.stringify(uwp.processNames));

// ---- 3) 选错对象：选了存档目录要给引导提示 ----
const mispick = analyzeInstallFolder(remoteDir);
mispick.isLikelySaveDir ? ok('选中存档目录时给出引导提示') : fail('存档目录误选未提示');

// ---- 3b) Unity：_Data\app.info → LocalLow\<公司>\<产品>（Blasphemous 2 实测回归）----
const unityInstall = path.join(tmp, 'Install', 'Blasphemous 2');
fs.mkdirSync(path.join(unityInstall, 'Blasphemous 2_Data'), { recursive: true });
fs.writeFileSync(path.join(unityInstall, 'Blasphemous 2_Data', 'app.info'), 'The Game Kitchen\nBlasphemous 2');
fs.writeFileSync(path.join(unityInstall, 'Blasphemous 2.exe'), 'exe');
const unitySave = path.join(process.env.USERPROFILE, 'AppData', 'LocalLow', 'The Game Kitchen', 'Blasphemous 2');
fs.mkdirSync(path.join(unitySave, 'SteamUser_123', 'Savegames'), { recursive: true });
fs.writeFileSync(path.join(unitySave, 'SteamUser_123', 'GlobalData.data'), 'save');
fs.writeFileSync(path.join(unitySave, 'SteamUser_123', 'Savegames', 'slot0.sav'), 'save');
const ru = analyzeInstallFolder(unityInstall);
ru.source === 'unity' ? ok('Unity 来源经 app.info 识别') : fail('Unity 来源', ru.source);
ru.name === 'Blasphemous 2' && ru.nameSource === 'unity' ? ok('产品名取自 app.info') : fail('Unity 产品名', `${ru.name}/${ru.nameSource}`);
ru.steamCandidates.some(c => c.abs === unitySave)
  ? ok('LocalLow\\公司\\产品 双层布局命中') : fail('LocalLow 未命中', JSON.stringify(ru.steamCandidates.map(c => c.abs)));
ru.steamCandidates[0]?.abs === unitySave
  ? ok('Unity 候选排名第一') : fail('Unity 候选未排第一', JSON.stringify(ru.steamCandidates[0]));

// ---- 3c) 安装目录内存档簇（GOG/绿色版）----
const portable = path.join(tmp, 'Install', 'Portable Game');
fs.mkdirSync(path.join(portable, 'Saves'), { recursive: true });
fs.writeFileSync(path.join(portable, 'PortableGame.exe'), 'exe');
fs.writeFileSync(path.join(portable, 'Saves', 'slot1.dat'), 'save');
const rp = analyzeInstallFolder(portable);
rp.steamCandidates.some(c => c.abs === path.join(portable, 'Saves'))
  ? ok('安装目录内 Saves\\ 存档簇命中') : fail('安装目录簇未命中', JSON.stringify(rp.steamCandidates.map(c => c.abs)));

// ---- 4) 真实 API 闭环：analyze → 添加 → 出现在扫描列表 ----
await import('../server/index.js');
const API = 'http://127.0.0.1:43299';
for (let i = 0; i < 50; i++) {
  try { if ((await fetch(`${API}/api/env`)).ok) break; } catch {}
  await new Promise(r => setTimeout(r, 100));
}
const ra = await (await fetch(`${API}/api/custom-game/analyze`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ installPath: gameInstall }),
})).json();
ra.success && ra.steamCandidates[0]?.rel === '%STEAM_USERDATA%\\123456\\remote'
  ? ok('analyze 路由返回与本地一致') : fail('analyze 路由', JSON.stringify(ra).slice(0, 200));

const add = await (await fetch(`${API}/api/custom-games`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    name: ra.name,
    steamSaveRelPath: ra.steamCandidates[0].rel,
    steamAppId: ra.steamAppId,
    processNames: ra.processNames,
    notes: '自动探测添加（测试）',
  }),
})).json();
add.success ? ok('自定义游戏以自动定位结果保存') : fail('保存失败', JSON.stringify(add).slice(0, 160));

const list = await (await fetch(`${API}/api/games`)).json();
const added = (list.games || []).find(g => g.id === add.game.id);
added && added.isSteamDetected && String(added.steamSavePath).includes('123456')
  ? ok('保存后进入扫描列表且 Steam 存档被扫描器解析到') : fail('扫描列表未解析到', JSON.stringify(added || list.games?.length));

// PCGW 紧凑缓存注入：离线候选应出现在分析结果中
const pcgwCache = path.join(process.env.SXSM_DATA_DIR, 'pcgw-compact.json');
fs.writeFileSync(pcgwCache, JSON.stringify({
  version: 1, generatedAt: '2026-11-30T00:00:00Z', builtAt: '2026-11-30T00:00:00Z', rows: 1,
  byAppId: { '123456': [{ path: '%APPDATA%\\PCGW\\My Cool Game', config: false, slot: '0', syncAll: true, title: 'My Cool Game' }] },
}), 'utf8');
const withPcgw = analyzeInstallFolder(gameInstall);
withPcgw.steamCandidates.some((c) => c.source === 'pcgw')
  ? ok('PCGW 缓存候选注入自定义游戏分析') : fail('PCGW 候选未注入', JSON.stringify(withPcgw.steamCandidates.map((c) => c.rel)));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
