# 沙雕工坊 SandScape · 沙雕设计与风蚀推演系统

面向海边沙雕节的浏览器端工作站：**TypeScript + three.js** 实现体素造型编辑，**自研体素/风蚀/稳定性算法**，重计算全部放在 **Web Worker**，作品与推演结果存入 **IndexedDB**。覆盖「作品库 → 造型编辑 → 堆塑工序 → 风蚀推演 → 稳定性评估 → 施工交底」完整链路。

> 业务背景：沙雕节每年二十多座、作品需撑两个月，去年三座被风刮塌。系统在开工前输出结构/风蚀评估、分层夯实与模板拆除顺序、可复现的 60 天风蚀周帧、红标风险与可导出的施工交底/风险清单。

## 快速开始

```bash
npm install
npm run dev        # 开发服务器 http://127.0.0.1:5180 （端口被占自动顺延）
```

其他命令：

```bash
npm run typecheck  # tsc --noEmit 严格类型检查
npm run build      # 生产构建到 dist/（含独立 Worker 包）
npm run preview    # 预览生产构建
npm run smoke      # Node 核心算法冒烟：规模/性能/复现/稳定性/工序/OBJ
node scripts/make-sample-obj.mjs   # 重新生成 public/samples/obelisk.obj
```

`scripts/browser-smoke.mjs` 是 Playwright 端到端 QA（可选）：需 `npm i -D playwright`（不下载浏览器，脚本默认驱动系统 Chrome，路径可用 `CHROME_PATH` 覆盖），并先在 5191 端口启动 `npx vite --port 5191 --strictPort`。

## 页面与功能对照

| 路由 | 页面 | 对应需求 |
| --- | --- | --- |
| `#/` | 作品库 | 作品库；内置 3 座测试作品、新建、复制、删除、重置、OBJ 导入、2D 等距缩略图 |
| `#/edit/:id` | 造型编辑 | 体素笔刷堆料/雕刻/喷胶、笔刷半径/强度、沙料三参数、撤销重做、OBJ 替换/示例、自动保存、快捷键 B/E/G、Ctrl+Z/Y/S |
| `#/process/:id` | 堆塑工序 | 按 0.18m 分层生成夯层参数（方量/用沙/周长/模板段/遍数/含水区间）、8 步工序、938 段模板与 **938 个工位的拆除顺序**（后支先拆、自上而下、同层对称）、3D 层带联动播放 |
| `#/erosion/:id` | 风蚀推演 | 60 天风向/风速/阵风/降雨序列（3 套预设 + 60 行可编辑表 + 种子重生成 + 另存）、Worker 演算、10 个周帧时间轴/播放、气象图与趋势图、风罗盘、雨后湿润颜色/粗糙度与雨粒子、**同种子哈希复现校验**、Run 入库与恢复、指标 JSON 导出 |
| `#/stability/:id` | 稳定性 | Worker 距离场分析：悬挑水平距离场 + 薄壁 3D 距离场脊线；红/橙 Instanced 旗标叠加、最大悬挑定位脉冲、指标卡、Top24 风险清单、阈值滑块、可分析任意推演周帧、CSV 导出 |
| `#/briefing/:id` | 施工交底 | 纸质交底书：工程概况/沙料/工序/分层表/全部拆模顺序/风蚀周帧结论/风险清单/安全应急/签署区；导出**独立 HTML**、Markdown、风险 CSV、浏览器打印/PDF |

## 体素规模与性能（本机实测）

- 内置旗舰「望海城堡」网格 **200×160×200 = 640 万单元格**，实沙 **2,065,348 体素（≥200 万）**；另含「太阳金字塔」（433 万格 / 94.5 万实沙）与「跃浪海豚」（316 万格 / 31.2 万实沙）。
- 60 天推演（10 个周帧、每帧一次完整稳定性分析）：**Node 约 2.8 s，浏览器 Worker 约 4.7 s**，远低于「两个月推演一分钟内」目标。
- 可复现：同种子两次运行终态 FNV 哈希与 10 个周帧哈希**逐字节一致**（Node 与浏览器 Worker 跨环境哈希相同，如城堡风暴序列终态 `45774a52d02343c7…`）；换种子结果必变；风暴序列损失约 23 万体素（含 8 天悬挑坍塌），平稳对照仅数百体素。
- 编辑流畅性：24³ 分块面剔除网格化，首屏分块异步构建（每 10 块让出一帧 + 进度条）；笔刷只改球内体素并按脏块重建（rAF 合并），统计防抖；所有重算在 Worker，主线程只负责渲染与交互。

## 核心算法（均为自研，无第三方体素/仿真库）

- **存储布局**：`idx = x + nx*(z + nz*y)`，`Uint8Array` 占用场 + `Uint8Array` 喷胶强度场（0..255）；体素边长 0.05~0.055m。
- **网格化**（`src/three/mesher.ts`）：24³ chunk，6 面邻居剔除，绕序与法线严格一致；顶点色 = 确定性哈希沙粒色差 × 夯层色带 + 胶场暗琥珀混合 + 雨后变暗偏冷；Canvas 生成颗粒 bump 纹理。
- **拾取**（`src/core/voxel.ts`）：射线先与网格世界 AABB slab 裁剪，再做 Amanatides–Woo DDA，相机在网格外也可命中，返回体素与面法线。
- **风蚀**（`src/core/erosion.ts`，引擎标识 `sandwind-voxel-1.0`）：
  - 表面集（mark + 增量 list）只遍历暴露体素，删除时增量加入新暴露邻居；
  - 每表面体素累积磨损量 `wear`，满 1 蚀去；风载 = 起动超额风速² × 风向-暴露面对准度（含顶面跃移/底面掏蚀）× 粒径可蚀性 × (1−材料抗蚀) × 确定性抖动；
  - 抗蚀由含水率水膜黏结（6~15% 最优钟形）、拌和加胶、局部喷胶场、雨后湿润共同决定；
  - 含水率随降雨/蒸发逐日演化，驱动视觉 wet；
  - 大风/暴雨日触发黏结-aware 坍塌：逐层到下一层 footprint 的曼哈顿距离场求悬挑，超材料允许长度的体素按超出比例用种子 RNG 确定性断裂；
  - 所有随机数来自单一种子 `mulberry32`（固定遍历顺序），无 `Math.random/Date` 进入推演路径；快照与终态用 FNV-1a 哈希。
- **稳定性**（`src/core/stability.ts`）：悬挑 = 每层到下一层实沙的 2D 曼哈顿距离场；薄壁 = 3D 曼哈顿距离场 + 6 邻域脊线估计厚度（d≥2 排除台座棱边噪声）；评分/等级与风险建议。
- **工序**（`src/core/process.ts`）：分层统计方量/密度用沙/轮廓周长/模板段；拆模排序按层倒序、同层 S→N→E→W 且按距中对称排序，每条带前置验收条件。
- **OBJ**（`src/core/obj.ts`）：自写解析（v/f、多边形扇化、负索引）+ 法向主导轴 2D 光栅化三角面体素化 + 边界洪水填充实体化；样例 `public/samples/obelisk.obj`（方尖碑）。

## 数据持久化（IndexedDB，库名 `sandscape-studio`）

- `works`：WorkRecord（含两个体素 Uint8Array），首次启动播种 3 座内置作品与 3 条天气序列（`kv/seed-version` 标记，可在作品库一键重置示例）；
- `sequences`：自定义天气序列；
- `runs`：RunRecord（含全部周帧体素快照、逐日统计、哈希、指纹），风蚀页自动恢复最近一次；
- `analyses`：稳定性分析记录（flags 旗标场），交底页复用。

## 目录

```
src/
  core/        纯算法与类型（可在 Worker/Node 复用，不依赖 DOM/three）
    types.ts rng.ts util.ts voxel.ts mesher 数据在 three/
    sand.ts weather.ts works.ts obj.ts stability.ts process.ts erosion.ts report.ts
  workers/sim.worker.ts   风蚀 + 稳定性后台计算
  data/db.ts              IndexedDB 封装与播种
  data/workerClient.ts    Worker Promise 客户端（缓冲克隆/转移、进度）
  three/                  VoxelViewer（three 场景/控制/旗标/雨效/笔刷预览）、mesher、thumbnail
  ui/                     无框架 DOM 组件、Canvas 图表
  pages/                  library editor process erosion stability briefing
  app/                    hash 路由与外壳
  styles.css
scripts/                   smoke / browser-smoke / 样例 OBJ 生成 / 诊断脚本
public/samples/obelisk.obj
```

## 操作提示

- 编辑：左键拖动 = 当前笔刷；右键拖动 = 旋转；滚轮 = 缩放；中键 = 平移；`B/E/G` 切换堆料/雕刻/喷胶；`Ctrl+Z/Y` 撤销重做；`Ctrl+S` 保存（另有 1.5s 防抖自动保存与离开页面前落库）。
- 复现推演：风蚀页种子默认固定（20261204）；改天气表/种子后请保持种子一致再点「同参数再跑一次并比对哈希」。
- 内置城堡已刻意布置：主堡东脸 0.8m 悬挑观景台（无有效支撑）、顶部 0.15m 薄壁沙鳍、东南迎风面预喷胶区——稳定性页应标红/橙，风暴序列中悬挑会在大风周确定性坍塌，便于演示完整闭环。
