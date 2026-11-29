import fs from 'fs';
import path from 'path';
import { parseContainersIndexDetailed, parseContainerFolderFiles } from './wgsEngine.js';

/**
 * 多存档槽位模型 —— 「槽位移植」的数据层。
 *
 * 槽位从实际文件/容器枚举（零游戏配置，与通用槽位匹配同一哲学）：
 *   - Steam 端：槽 = 文件。`user<N>.dat` 是第 N 栏；`userN.dat.bak1` 与
 *     版本后缀（userN_1.0.X.dat）是滚动备份；其余（shared.dat 等）是全局态。
 *   - Xbox 端：槽 = wgs 容器。`save<N>` 是第 N 栏，`restore<N>` 是其备份，
 *     其余容器（sharedData 等）是全局态；容器内 blob 的逻辑名可回填槽号。
 *
 * slotNo 是跨端对齐的键：丝之歌实测 save1..4 ↔ user1..4.dat 一一对应。
 */

const STEAM_SLOT_RE = /^(?:\d+_)?user(\d+)\.dat$/i;
const STEAM_BAK_RE = /^(?:\d+_)?user(\d+)\.dat\.(bak\d*)$/i;
const STEAM_VERSIONED_RE = /^(?:\d+_)?user(\d+)_\d+(?:\.\d+)*\.dat$/i;
const XBOX_SAVE_RE = /^save(\d+)$/i;
const XBOX_RESTORE_RE = /^restore(\d+)$/i;
const LOGICAL_SLOT_RE = /^user(\d+)/i;

/** Steam 端单个文件 → { slotNo, kind } 或 null（非槽位文件）。 */
export function classifySteamSaveFile(name) {
  const bak = STEAM_BAK_RE.exec(name);
  if (bak) return { slotNo: Number(bak[1]), kind: 'backup' };
  const slot = STEAM_SLOT_RE.exec(name);
  if (slot) return { slotNo: Number(slot[1]), kind: 'slot' };
  const ver = STEAM_VERSIONED_RE.exec(name);
  if (ver) return { slotNo: Number(ver[1]), kind: 'backup' };
  return null;
}

const KIND_ORDER = { slot: 0, backup: 1, global: 2 };

/** 枚举 Steam 端槽位。 */
export function enumerateSteamSlots(steamPath) {
  const out = [];
  try {
    for (const e of fs.readdirSync(steamPath, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      const cls = classifySteamSaveFile(e.name);
      const abs = path.join(steamPath, e.name);
      let stat;
      try { stat = fs.statSync(abs); } catch { continue; }
      out.push({
        name: e.name,
        abs,
        size: stat.size,
        mtime: stat.mtime.toISOString(),
        slotNo: cls ? cls.slotNo : null,
        kind: cls ? cls.kind : 'global',
      });
    }
  } catch {
    return [];
  }
  return out.sort((a, b) =>
    (KIND_ORDER[a.kind] - KIND_ORDER[b.kind])
    || ((a.slotNo ?? 99) - (b.slotNo ?? 99))
    || a.name.localeCompare(b.name));
}

/** 枚举 Xbox 端槽位（容器=槽位）。 */
export function enumerateXboxSlots(wgsPath) {
  const out = [];
  try {
    const idx = parseContainersIndexDetailed(path.join(wgsPath, 'containers.index'));
    for (const container of idx.containers) {
      const dir = path.join(wgsPath, container.guidHex);
      let kind = 'global';
      let slotNo = null;
      const save = XBOX_SAVE_RE.exec(container.containerName);
      const restore = XBOX_RESTORE_RE.exec(container.containerName);
      const userNamed = /^user(\d+)$/i.exec(container.containerName);
      if (save) { kind = 'slot'; slotNo = Number(save[1]); }
      else if (restore) { kind = 'backup'; slotNo = Number(restore[1]); }
      else if (userNamed) { kind = 'slot'; slotNo = Number(userNamed[1]); }
      for (const m of parseContainerFolderFiles(dir)) {
        if (!m.blobPath || !fs.existsSync(m.blobPath)) continue;
        let stat;
        try { stat = fs.statSync(m.blobPath); } catch { continue; }
        let entrySlotNo = slotNo;
        if (entrySlotNo === null) {
          const logical = LOGICAL_SLOT_RE.exec(m.logicalFileName || '');
          if (logical) entrySlotNo = Number(logical[1]);
        }
        out.push({
          container: container.containerName,
          logicalFileName: m.logicalFileName,
          blobPath: m.blobPath,
          size: stat.size,
          mtime: stat.mtime.toISOString(),
          slotNo: entrySlotNo,
          kind: kind === 'slot' && entrySlotNo === null ? 'global' : kind,
        });
      }
    }
  } catch {
    return [];
  }
  return out.sort((a, b) =>
    (KIND_ORDER[a.kind] - KIND_ORDER[b.kind])
    || ((a.slotNo ?? 99) - (b.slotNo ?? 99))
    || (a.container || '').localeCompare(b.container || ''));
}
