# 发布清单（Release Checklist）

1. **前置检查**
   - [ ] `npm test` 全绿（当前基线：287+ PASS，0 FAIL）
   - [ ] `npm run build` 通过
   - [ ] 更新 `package.json` 版本号与 `README.md` 变更说明
2. **打包**
   - [ ] `npm run electron:build`
   - [ ] 产物：`release/Steam-Xbox-Save-Migrator-<version>.exe`（portable，约 74MB）
   - [ ] 目录版：`release/win-unpacked/`
3. **实机冒烟**
   - [ ] 便携 exe 冷启动，内嵌后端 `http://127.0.0.1:3001/api/env` 返回 200
   - [ ] 槽位移植、PCGW 数据包下载/清除、PGS 备份各跑一次
4. **发布**
   - [ ] `gh release create v<version> --title "v<version>" --notes-file RELEASE_NOTES.md`
   - [ ] 上传 portable exe 与 `win-unpacked.zip`
   - [ ] 同步更新部署目录 `D:\down\t\xbox-steam\release\`
5. **回滚预案**
   - [ ] 保留上一版 exe 与 `win-unpacked/`
   - [ ] 出现数据问题时：停止云同步 → 用备份中心还原 → 回退上一版