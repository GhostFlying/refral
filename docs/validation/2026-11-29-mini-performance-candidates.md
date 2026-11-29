# Refral：Mac mini 两小时性能调查 · 2026-11-29

开始 20:20:58，证据汇总于 22:16:48（UTC+8）。仅 Mini 本机，未使用笔记本样本或委派。计时不含本报告阅读时间。

## 候选列表：不以单项提升替代全套门槛

| 候选（相互不叠加） | 目标 | 三对初筛，基线 → 候选 p50 / p95 | 全套目标 Δ p50 / p95，A/B；B/A | 冻结规则结论 |
|---|---|---:|---:|---|
| JS：复用完整二维 mip 描述 `37c0e14` | aquarium-20k/js | 71.150 / 73.415 → 64.520 / 66.110 | -5.810 / -5.815；-7.420 / -8.175 | tradeoff: inspect image; native drift; repeated regression: aquarium/js p95; unconfirmed regression |
| Rust ①：入口优先窄标量记录 `efaf3e9` | animometer/rust | 28.925 / 31.305 → 26.375 / 27.870 | -2.635 / -2.295；-2.550 / -2.255 | tradeoff: inspect image; native drift; repeated regression: aquarium-20k/js p50, aquarium-20k/js p95, cubemap/rust p50, interactive-cubes/rust p95 |
| Rust ②：在标量分派内选窄记录 `6415cff` | animometer/rust | 28.880 / 30.270 → 26.545 / 27.995 | -2.155 / -1.820；-2.245 / -1.820 | pending: inspect image; native drift; unconfirmed regression |

单位均是 **CPU ms/帧**，负 Δ 表示更快。A=同一 main 对照，B=各自候选。Rust ②包含相同的窄记录实现，只移动分派点；不是可累加收益。矩阵中原生数值是同期重测，不是对原生做了优化。

**给 review 的顺序：Rust ②优先；Rust ①不单独合入；JS mip 暂缓。本轮没有自动推荐、也没有合入渲染补丁。**

- **Rust ②是最值得保留的版本。** 原始 Animometer/Rust 在两个独立顺序分别省 2.155、2.245 ms/帧（p50），p95 都省 1.820 ms。Rust ①的 Cube Map、Cubes 和非目标 Aquarium 20K/JS 重复警报在 ②未再重复。代价是 ②的目标收益略小。②自身仍有原生 Cubes p50 两次漂移、Shapes 不同后端各一次报警，以及原生 Aquarium 两张未见截图（分别为 2 和 3 个像素、最大 RGB 差 1）。**没有重复的 Refral 回退，不等于已经证明无回退。** 不作干净通过处理。
- **Rust ①解释了为什么能提速，不能仅凭它批准交付。** 固定 draw 下标量更新的边际成本下降约 24 ns/次；原始 Animometer 的实测输入命令缩短 2.88 MB/帧，执行批数 50→28，draw 数不变。它不能解释零更新的 Refral 固定开销，也不能外推到所有 WebGL 应用。
- **JS mip 确实加快大 Aquarium，但不是免费收益。** 大场景 p50 省 5.810–7.420 ms；小 Aquarium p95 的两次完整对照分别慢 0.875/0.755 ms，额外交叉检验仍有一块报警。四页诊断中两页候选各自最慢的 6 帧都没有可见主线程 GC 重叠，不能把这次回退简单归到 GC。缓存存活时间随纹理而不随 draw，见下方内存与删除实测。
- **专项复核：** 对于 ②，Shapes 单独按 BAAB 又跑了 36 个页面轮次，JS p50 −0.065 ms、Rust p95 −0.073 ms，36 张图与各自同 SHA 参考相同；先前这两条单向报警没有在独立复核中复现。原始矩阵与未审原生图均保留。对于 ①，Aquarium 20K/JS 额外三路交叉的 p95 Δ +0.525、−0.290 ms；只测 JS 时两个块反向（p50 −0.808、+0.960 ms）。不能把一个顺序当作因果结论。

- **JS 归因再隔离：** 在同一 control checkout、同一 URL 上只替换候选改过且 JS 页面实际加载的 `batch.ts`。八臂只请求编译器 Wasm，没有调用 Rust 渲染核心。ABBA 的 p50/p95 Δ 为 −0.072/−0.008 ms，BAAB 为 +0.457/+0.315 ms。差值随顺序换向，现有证据不支持把先前的 JS 回退归因于这个文件，也不足以证明真实影响严格为零。

**下一笔工程投入：共享 host 对顶点、片元 uniform 分开复用，而不是继续削单个 setter。** 在原版 Animometer，20,000 draw 的片元 uniform 有 19,999 笔与上一笔逐字节相同；顶点则 0 笔相同。Aquarium 20K 的片元相同为 20,094/20,110，Cube Map 是 0/176。独立模型在 7 个配置 × 两个后端逐一精确复核了现行 arena 的实际上传字节；预测原版 Animometer 和 Aquarium 20K 各可少写约 5.1 MB/帧，Cube Map 为 0。这是**上传字节机会，不是已经实现或量到的加速**。下轮以这两个真实场景为目标，用 Cube Map 等零命中场景约束比较开销，再走同一套门槛。

## 协议与测试

`d2d06a8`；Apple M6（Darwin 27.2.0），arm64，Metal 硬件，Chrome 158.0.8127.37，Node v24.14.0，pnpm 10.12.3。单 GPU 锁、headless、逐页串行。全套 12 个 24 格 bundle、103,680 个正式采样帧（不含筛查、补测、热身）。每格每次 3 轮×30 热身+120 计时，每轮新页面。同一 case 每个后端工作量相同；计时含应用更新、参数准备、JS/Wasm 传输、主机编码与 gl.flush 返回，不等于 GPU 完成或帧间隔。构建与图片哈希在各 bundle；原生是 Chrome WebGL/ANGLE Metal，而非 Node 或 ANGLE-on-Dawn。

使用冻结的八场景、三后端 A/A 噪声包（Mini：`artifacts/browser-baseline-v1/20261128T110819.009252Z/comparison.json`），分类规则及图片白名单未改，不删慢轮。各比较独立合并 360 个原始帧取经验分位数，不把不同场景平均成总分。低于计时器精度的差不解读。独立 follow-up 是归因证据，不改写原矩阵或通过记录。

## 机制和边界

- JS：每个 registry 托管的二维纹理仅缓存一个成功解析的多层列表；继续逐 draw 检查反馈环、采样参数等，内容/存储或过滤参数变化时失效。不会跳过 mipmap 生成或 GPU 上传。预测只对重复采样同一完整纹理获益。

- Rust ①：模块声明 opcode 29 后，uniform1f 使用 24 B 而非 48 B 的输入命令，完整 location 和 f64 不变。旧模块继续 48 B。原始 Animometer 的 120,000 次更新每帧少写 2,880,000 B **逻辑命令**，不是少传这些 GPU 字节。原始实现每条 enqueue 都先试标量特例。

- Rust ②：先做原有操作分派，只在已选标量的分支内检查能力；Rust 二进制与 ① 一样。Cubes 在 ①/control 都是每帧 8,004 条命令、464,180 B 输入、4 drains；字节数不变并不排除适配器分派/JIT 或运行顺序影响。

**额外的命令审计**（另跑，计时后只拦截下一帧 API，不取其性能）。同一 Chrome、同一实际 Wasm 两个版本，每行实测差值与 `24 × uniform1f` 核对。

| 场景 | draw | uniform1f | Rust 输入字节 A → B | B 少写 | 批执行数 A → B |
|---|---:|---:|---:|---:|---:|
| animometer | 20,000 | 120,000 | 6,480,036 → 3,600,036 | 2,880,000 | 50 → 28 |
| cubemap | 176 | 56 | 67,264 → 65,920 | 1,344 | 60 → 60 |
| aquarium | 610 | 1,221 | 157,536 → 128,232 | 29,304 | 138 → 138 |
| aquarium-20k | 20,110 | 40,221 | 4,135,536 → 3,170,232 | 965,304 | 168 → 161 |

JS 和 Rust ①：各通过 pnpm check、ci:check、actual-Wasm（分别 74 与 76）、232 个真实 Chrome 用例。原始 CTS 按文件计：纹理 3 个 × native/JS/Rust；uniform 30 个 × 三路。窄协议额外双向兼容实测：新适配器+旧模块 76，新+新 76，旧适配器+新模块 74。每次的命令、输出和真实二进制见对应目录（非 mock）。

Rust ②也通过同样的完整验证：pnpm check、ci:check、实际 Wasm（76）、Chrome（232）、原始 uniform CTS 30 个文件 × 三路。

### 独立 CPU profile（非正式帧计时）

- JS：复用完整二维 mip 描述，纹理层数检查 + image 两处的非 idle 叶采样时间占比 A/B/B/A：13.57%, 7.56%, 8.62%, 12.31%。每页 8 热身 + 20 采样，有 CDP 开销；百分比不等于每帧节约的毫秒。

- Rust ①：入口优先窄标量记录，适配器 enqueue的非 idle 叶采样时间占比 A/B/B/A：11.75%, 4.32%, 3.99%, 10.84%。每页 8 热身 + 20 采样，有 CDP 开销；百分比不等于每帧节约的毫秒。

## 固定 20,000 draw 的 uniform 对照

固定几何和占屏，仅改变逐 draw 的 uniform1f 调用数；setup 只有帧级的 6 次写，其他行额外有 20,000 draws 和 0/1/3/6 次写每 draw。每页有实际 API 计数与截图。同一列取各块分位数均值；这是单应用成本分解而非孤立函数的耗时。

| 每 draw 更新数 | native 同基线 | js 同基线 | rust 同基线 | Rust A（ABBA） | Rust ① B（ABBA） |
|---|---:|---:|---:|---:|---:|
| setup | 0.022 / 0.035 | 0.167 / 0.300 | 0.170 / 0.288 | 0.185 / 0.290 | 0.180 / 0.305 |
| 0 | 1.415 / 1.648 | 15.360 / 21.858 | 16.400 / 17.643 | 16.405 / 17.552 | 16.433 / 17.562 |
| 1 | 1.452 / 1.550 | 18.070 / 19.430 | 18.582 / 19.795 | 18.538 / 19.762 | 18.053 / 19.230 |
| 3 | 1.845 / 2.495 | 23.120 / 24.347 | 22.722 / 24.098 | 22.810 / 24.085 | 21.375 / 23.007 |
| 6 | 2.900 / 3.435 | 30.505 / 31.730 | 29.048 / 30.153 | 29.043 / 30.135 | 26.170 / 27.543 |

**p50 有效成本**（ns）：固定 draw = (0 更新 − setup) / 20,000；每次更新按 (6 更新 − 0 更新) / 120,000。包括循环、边界、批处理和 flush 等变化，不作不同应用的线性外推。

- native 同基线：固定 draw 69.6 ns；6 写档均摊 12.4 ns/次。

- js 同基线：固定 draw 759.6 ns；6 写档均摊 126.2 ns/次。

- rust 同基线：固定 draw 811.5 ns；6 写档均摊 105.4 ns/次。

- Rust A（ABBA）：固定 draw 811.0 ns；6 写档均摊 105.3 ns/次。

- Rust ① B（ABBA）：固定 draw 812.6 ns；6 写档均摊 81.1 ns/次。

**共享 host 的实测线索**：两种顺序 × 3 轮的基线中，JS/Rust 的 setup 每帧报告 32 B 上传、1 个新 bind group、1 次 submit；一加 20,000 draw 就是 **10,230,464 B、40 个新 bind group、1 次 submit**，不论每 draw 是 0、1、3 还是 6 次更新。`uploadedBytes` 是 host 计数，不是显卡总线计数；bind group 是创建数，不是绑定调用数。每页 `performance.now()` 首次观测到非零步长范围 5–15 µs。

**在冻结套件中有多普遍？** 下表为一个完整控制 bundle，各路每个指标取三个轮次的每帧平均再取中位数。上传是整个 host 的累计值，不自动全部归到 uniform。

| 原版场景 | draw/帧 JS / Rust | host 上传 MiB/帧 JS / Rust | 新 bind group/帧 JS / Rust |
|---|---:|---:|---:|
| animometer | 20,000 / 20,000 | 9.757 / 9.757 | 40.0 / 40.0 |
| animometer-attrib-256 | 256 / 256 | 5.019 / 5.019 | 2.0 / 2.0 |
| aquarium | 610 / 610 | 0.318 / 0.318 | 55.0 / 55.0 |
| aquarium-20k | 20,110 / 20,110 | 9.834 / 9.834 | 101.0 / 101.0 |
| cubemap | 176 / 176 | 0.127 / 0.127 | 15.0 / 15.0 |
| suzanne-3000 | 2,600 / 2,600 | 1.268 / 1.268 | 6.0 / 6.0 |
| interactive-cubes | 2,000 / 2,000 | 0.976 / 0.976 | 4.0 / 4.0 |
| shapes-four | 369 / 369 | 0.180 / 0.180 | 9.0 / 9.0 |

单独审计基线每场景下一帧：在 uniform arena 入口检查与上一笔 draw 是否同一 layout 且两段字节逐一相同，同时统计实际 WebGPU 调用；不以这些侵入窗口报告速度。

| 场景/后端 | arena 调用 | 相邻相同 | 两段有效 B | writeBuffer 次数 / B | group 0 设置次数 |
|---|---:|---:|---:|---:|---:|
| animometer-uniforms-0/js | 20,000 | 19,999 | 960,000 | 42 / 10,230,464 | 20,002 |
| animometer-uniforms-0/rust | 20,000 | 19,999 | 960,000 | 42 / 10,230,464 | 20,002 |
| animometer-uniforms-6/js | 20,000 | 0 | 960,000 | 42 / 10,230,464 | 20,002 |
| animometer-uniforms-6/rust | 20,000 | 0 | 960,000 | 42 / 10,230,464 | 20,002 |
| animometer/js | 20,000 | 0 | 960,000 | 42 / 10,230,464 | 20,002 |
| animometer/rust | 20,000 | 0 | 960,000 | 42 / 10,230,464 | 20,002 |
| aquarium/js | 610 | 18 | 181,776 | 13 / 333,264 | 613 |
| aquarium/rust | 610 | 18 | 181,776 | 13 / 333,264 | 613 |
| cubemap/js | 176 | 0 | 54,592 | 14 / 133,328 | 185 |
| cubemap/rust | 176 | 0 | 54,592 | 14 / 133,328 | 185 |

再次独立逐段审计（单帧）；相同表示**同一 layout 且字节相等**，不跨不相邻的 draw。两路数据独立实测。顶点或片元独立重复不代表整笔相同。

| 实际 workload | draw | 相邻顶点相同 JS / Rust | 相邻片元相同 JS / Rust | 两段都相同 JS / Rust |
|---|---:|---:|---:|---:|
| animometer-uniforms-0 | 20,000 | 19,999 / 19,999 | 19,999 / 19,999 | 19,999 / 19,999 |
| animometer-uniforms-6 | 20,000 | 0 / 0 | 19,999 / 19,999 | 0 / 0 |
| animometer | 20,000 | 0 / 0 | 19,999 / 19,999 | 0 / 0 |
| aquarium | 610 | 18 / 18 | 594 / 594 | 18 / 18 |
| cubemap | 176 | 0 / 0 | 0 / 0 | 0 / 0 |
| aquarium-20k | 20,110 | 18 / 18 | 20,094 / 20,094 | 18 / 18 |
| animometer-attrib-256 | 256 | 255 / 255 | 255 / 255 | 255 / 255 |

**零更新档的下一步依据**：基线同一 case，3 后端，各 2 个 CDP profile；列出两个非空闲采样窗口的叶时间百分比。浏览器原生 C++ 和驱动不一定归到可读符号，不能横比各列百分比代替计时。

- js：runtime / other 34.533 / 34.479%；browser-host 29.032 / 28.425%；core-js 25.614 / 25.506%；webgl 5.723 / 5.233%。具体函数与 URL 见 CPU profile 汇总（Mini：`artifacts/perf-investigation/mini-142/fixed-profile/metrics.json`）。

- rust：runtime / other 34.041 / 33.244%；browser-host 25.871 / 28.154%；wasm (all modules) 16.503 / 16.249%；core-wasm 16.939 / 15.078%。具体函数与 URL 见 CPU profile 汇总（Mini：`artifacts/perf-investigation/mini-142/fixed-profile/metrics.json`）。

### 下轮假设：按 shader stage 单独复用 arena 的偏移

拦截实际每笔 stage、逐字节比较，不改变任何 GPU 调用；用设备真实的对齐/页容量，分别模拟原布局与“仅在同一页复用紧邻的相同 stage”。每次 upload 或换页重置。基线模型须逐场景精确等于实际 arena writer 字节才列为预测。其余 host 上传不计；可少写多少 B **不是**已经节省的 CPU 毫秒。

| 场景 | 实际 arena 字节（JS / Rust） | 独立复用预测 B（JS / Rust） | 页片段数（基线 → 预测，JS / Rust） |
|---|---:|---:|---:|
| animometer-uniforms-0 | 10,230,400 / 10,230,400 | 272 / 272 | 40 → 1 / 40 → 1 |
| animometer-uniforms-6 | 10,230,400 / 10,230,400 | 5,120,640 / 5,120,640 | 40 → 20 / 40 → 20 |
| animometer | 10,230,400 / 10,230,400 | 5,120,640 / 5,120,640 | 40 → 20 / 40 → 20 |
| aquarium | 332,912 / 332,912 | 171,792 / 171,792 | 2 → 1 / 2 → 1 |
| cubemap | 132,912 / 132,912 | 132,912 / 132,912 | 1 → 1 / 1 → 1 |
| aquarium-20k | 10,310,832 / 10,310,832 | 5,167,440 / 5,167,440 | 40 → 20 / 40 → 20 |
| animometer-attrib-256 | 130,832 / 130,832 | 272 / 272 | 1 → 1 / 1 → 1 |

建议先做 shared browser-host 最小原型：当前页最多保留最近一组 layout、长度、偏移，对不可变页数据比较；两段都重复时可跳过相同 group/offset 的设置；任一段变化仍提交正确偏移。新 pass 须重新绑定，新 program/layout、换页或 submit 不跨界复用；专门覆盖 A→B→A 及两 stage 单独变化。先测真正的 Aquarium 20K 与原始 Animometer；零更新只作机制对照。Cube Map 零命中，是比较/分支成本的负对照。保持现有准入门槛；不建议把字节下降写成预计帧率提升。

## 内存与所有权（JS 候选）

| 场景 | 稠密有效 / backing B（两版本相同） | 稀疏有效 / backing B（同） | 3 次已采 backing 峰的中位数 MiB，A → B |
|---|---:|---:|---:|
| suzanne-3000 | 494,784 / 589,824 | 3,072 / 1,048,576 | 15.937 → 15.938 |
| interactive-cubes | 544,000 / 589,824 | 4,352 / 1,048,576 | 16.972 → 19.037 |
| shapes-four | 80,352 / 131,072 | 5,888 / 1,048,576 | 11.311 → 11.314 |

24 页探针，持有的 uniform 视图均完整。Cubes 的采样峰变大，不能据此称其稳定增大或总内存下降；非总 JS heap / 进程 / GPU 峰值。单独真实纹理试验：持有未变化纹理的 256 笔 draw，A/B 持有 256/1 个描述列表（都 4 个 storage）；16 个稀疏版本都是 16 个列表/64 个 storage，原快照未变，最终像素 [95,0,0,255]。128 个活纹理，强制 GC 后 A/B 可达列表 0/128，删除后均为 0，两次顺序反转复现。**少分配不等于少常驻**；代价随同时存活且使用多级纹理的个数增加。

## 独立交叉复测（不覆盖验收判定）

**JS：复用完整二维 mip 描述 · crossover**。两块 ABBA / BAAB；每臂 3 轮，用两次 A 或 B 的分位数均值计算 Δ。超过本格冻结幅度且至少两轮同向才标记。

| 观察项 | 门槛 ms | ABBA Δ（标记） | BAAB Δ（标记） |
|---|---:|---:|---:|
| aquarium/js p95 | 0.495 | +0.187（否） | +0.645（是） |
| aquarium/native p50 | 0.070 | +0.010（否） | -0.005（否） |
| aquarium/native p95 | 0.115 | +0.040（否） | +0.032（否） |

**Rust ①：入口优先窄标量记录 · crossover**。两块 ABBA / BAAB；每臂 3 轮，用两次 A 或 B 的分位数均值计算 Δ。超过本格冻结幅度且至少两轮同向才标记。

| 观察项 | 门槛 ms | ABBA Δ（标记） | BAAB Δ（标记） |
|---|---:|---:|---:|
| cubemap/rust p50 | 0.080 | -0.008（否） | +0.128（是） |
| cubemap/native p50 | 0.065 | -0.002（否） | -0.010（否） |
| cubemap/native p95 | 0.100 | -0.000（否） | -0.023（否） |

**Rust ①：入口优先窄标量记录 · large-crossover**。两块 ABBA / BAAB；每臂 3 轮，用两次 A 或 B 的分位数均值计算 Δ。超过本格冻结幅度且至少两轮同向才标记。

| 观察项 | 门槛 ms | ABBA Δ（标记） | BAAB Δ（标记） |
|---|---:|---:|---:|
| aquarium-20k/js p50 | 0.435 | +0.292（否） | -0.250（否） |
| aquarium-20k/js p95 | 0.235 | +0.525（是） | -0.290（否） |
| interactive-cubes/rust p95 | 0.345 | -0.065（否） | -0.320（否） |
| aquarium-20k/native p50 | 0.150 | -0.058（否） | +0.040（否） |
| aquarium-20k/native p95 | 0.030 | -0.015（否） | +0.010（否） |
| interactive-cubes/native p50 | 0.200 | -0.115（否） | -0.212（是） |
| interactive-cubes/native p95 | 0.140 | +0.085（否） | -0.170（是） |

**Rust ②：Shapes 专项复测**。一次 BAAB，每臂 3 轮，保留三路；主关注 JS p50 和 Rust p95（原全套两种顺序各仅一个越界）。不以该结果代替另一套完整基线。

| 路径 | p50 / p95 Δ | p50 / p95 冻结幅度 | 对本 SHA 原始截图有差异的轮次 |
|---|---:|---:|---:|
| native | -0.010 / 0.013 | 0.075 / 0.110 | 0/12 |
| js | -0.065 / 0.033 | 0.090 / 0.100 | 0/12 |
| rust | -0.075 / -0.072 | 0.095 / 0.155 | 0/12 |

**Aquarium 20K JS 独立页**：只启动 JS 路径，无前序原生或 Rust 页。各臂一轮 30+120，ABBA / BAAB Δ p50/p95 分别为 -0.808 / -0.823；0.960 / 1.020 ms。单轮不能套用三轮门槛。每页请求的 Wasm：/artifacts/compiler/compiler.wasm；可映射到磁盘的 package 源文件数 [36, 36, 36, 36, 36, 36, 36, 36]；这些源文件在八臂中集合是否完全相同：True，其中 A/B 哈希不同的文件：/packages/core-wasm/src/batch.ts。这不证明没有启动顺序、V8 编译或系统状态影响。

**再隔离被加载的 TypeScript 文件**：八臂全部运行同一干净 control checkout、相同 URL 和相同 compiler/core 二进制。唯一实验变量是 Vite 读入并转换的 `packages/core-wasm/src/batch.ts` 源文件，A/B 都经同一个 load hook；逐臂核验所服务源文件哈希、实际请求、JS 后端、20,110 draw 和硬件。没有调用 Rust 核心。ABBA、BAAB 的 Δ p50/p95：-0.072 / -0.008；0.457 / 0.315 ms；8 臂共 1 种截图。每臂仅 1 轮，不能替代全套三轮门槛；这一试验针对模块加载/编译的间接影响，而不是 Rust 传输在 JS 热路径执行。

### Aquarium 500 JS：慢帧落在哪里？

| 诊断臂 | 最慢 6 帧平均 CPU / flush / 与 GC 重叠 ms | 其余 114 帧平均 CPU / flush / 与 GC 重叠 ms | 最慢帧命中 GC |
|---|---:|---:|---:|
| A | 7.123 / 0.206 / 0.055 | 5.204 / 0.170 / 0.072 | 2/6 |
| B | 6.362 / 0.196 / 0.000 | 4.317 / 0.160 / 0.003 | 0/6 |
| B | 7.526 / 0.213 / 0.000 | 5.521 / 0.189 / 0.005 | 0/6 |
| A | 8.403 / 0.214 / 0.138 | 5.169 / 0.168 / 0.091 | 4/6 |

V8 GC 区间取 renderer 主线程并集，flush 含标记开销。trace 侵入且样本少，时序重叠不证明因果；无可见事件不代表无 GC。

## 渲染一致性

- JS：复用完整二维 mip 描述：144 次同路 A/B 截图，137 张相同；6 张落入预先记录的像素/姿态处理；1 张新图。aquarium-20k/native 第 1 对第 2 轮：4/480000 像素不同、RGB 最大 1、alpha 不同 0

- Rust ①：入口优先窄标量记录：144 次同路 A/B 截图，131 张相同；10 张落入预先记录的像素/姿态处理；3 张新图。aquarium-20k/native 第 1 对第 1 轮：1/480000 像素不同、RGB 最大 1、alpha 不同 0；aquarium-20k/native 第 2 对第 2 轮：1/480000 像素不同、RGB 最大 1、alpha 不同 0；aquarium-20k/native 第 2 对第 3 轮：2/480000 像素不同、RGB 最大 1、alpha 不同 0

- Rust ②：在标量分派内选窄记录：144 次同路 A/B 截图，136 张相同；6 张落入预先记录的像素/姿态处理；2 张新图。aquarium-20k/native 第 1 对第 1 轮：2/480000 像素不同、RGB 最大 1、alpha 不同 0；aquarium-20k/native 第 1 对第 2 轮：3/480000 像素不同、RGB 最大 1、alpha 不同 0

这里比较**同一路 A vs B**，不代表复出了原生 WebGL 的每个像素。Aquarium 的既有对原生色阶差异、Shapes 的既有点边缘差异不因本轮而消失。未经批准的新截图未加入白名单。逐图统计见 images.json（Mini：`artifacts/perf-investigation/mini-142/images.json`）。

## 完整矩阵与复现

已从原始帧重新计算 288 对 p50/p95，并核对 864 份逐帧 JSON、864 张截图和候选 Git bundle。见完整性核对（Mini：`artifacts/perf-investigation/mini-142/verified.json`）与原始文件 SHA-256（Mini：`artifacts/perf-investigation/mini-142/frame-hashes.json`）。

每臂的 `command.json`（cwd / SHA / argv / env）、原始逐帧 JSON、PNG、校验日志均位于主 checkout 的 `artifacts/perf-investigation/mini-142/`，`full-*-{control,candidate}/{external,three}` 链接到各次原始输出。对现有数据重算：`python3 artifacts/perf-investigation/mini-142/report.py`。重新测量：在主 checkout 加载 `source artifacts/draw-snapshot-release/handoff/mini-env.sh`，`export REFRAL_RUSTUP=$(which rustup)`；按 queue 中的基线和候选 SHA 准备干净工树，把 queue 复制到新的输出目录，再 `pnpm bench:investigate <新目录>/queue.json --minutes 120`。不要复用已完成的 checkpoint 来冒充新样本。锁与 headless 环境见 `tools/mini_gpu.py`。

### JS：复用完整二维 mip 描述

对照 1（先 A 后 B）：

| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer/native | 2.930 / 3.640 | 2.950 / 3.480 | 0.020 / -0.160 | 0.683 / -4.396 |
| animometer/js | 29.755 / 30.970 | 30.025 / 31.205 | 0.270 / 0.235 | 0.907 / 0.759 |
| animometer/rust | 28.695 / 29.755 | 28.730 / 29.795 | 0.035 / 0.040 | 0.122 / 0.134 |
| animometer-attrib-256/native | 0.060 / 0.075 | 0.060 / 0.075 | 0.000 / -0.000 | 0.000 / -0.000 |
| animometer-attrib-256/js | 5.585 / 5.910 | 5.510 / 5.905 | -0.075 / -0.005 | -1.343 / -0.085 |
| animometer-attrib-256/rust | 5.660 / 6.020 | 5.695 / 6.035 | 0.035 / 0.015 | 0.618 / 0.249 |
| aquarium/native | 1.335 / 1.515 | 1.355 / 1.545 | 0.020 / 0.030 | 1.498 / 1.980 |
| aquarium/js | 5.015 / 5.560 | 4.900 / 6.435 | -0.115 / 0.875 | -2.293 / 15.737 |
| aquarium/rust | 4.970 / 5.815 | 5.175 / 6.220 | 0.205 / 0.405 | 4.125 / 6.965 |
| aquarium-20k/native | 3.750 / 4.020 | 3.765 / 3.940 | 0.015 / -0.080 | 0.400 / -1.990 |
| aquarium-20k/js | 71.275 / 72.975 | 65.465 / 67.160 | -5.810 / -5.815 | -8.152 / -7.968 |
| aquarium-20k/rust | 53.345 / 54.560 | 53.080 / 54.235 | -0.265 / -0.325 | -0.497 / -0.596 |
| cubemap/native | 0.595 / 0.760 | 0.590 / 0.715 | -0.005 / -0.045 | -0.840 / -5.921 |
| cubemap/js | 3.210 / 4.415 | 3.405 / 4.855 | 0.195 / 0.440 | 6.075 / 9.966 |
| cubemap/rust | 4.330 / 5.060 | 4.615 / 5.420 | 0.285 / 0.360 | 6.582 / 7.115 |
| suzanne-3000/native | 2.140 / 2.430 | 2.505 / 3.920 | 0.365 / 1.490 | 17.056 / 61.317 |
| suzanne-3000/js | 5.225 / 5.530 | 5.380 / 5.695 | 0.155 / 0.165 | 2.967 / 2.984 |
| suzanne-3000/rust | 5.120 / 5.730 | 5.185 / 5.655 | 0.065 / -0.075 | 1.270 / -1.309 |
| interactive-cubes/native | 3.335 / 5.805 | 4.725 / 6.220 | 1.390 / 0.415 | 41.679 / 7.149 |
| interactive-cubes/js | 5.285 / 5.645 | 5.310 / 5.725 | 0.025 / 0.080 | 0.473 / 1.417 |
| interactive-cubes/rust | 5.395 / 6.080 | 5.300 / 6.070 | -0.095 / -0.010 | -1.761 / -0.164 |
| shapes-four/native | 0.670 / 1.135 | 0.675 / 1.165 | 0.005 / 0.030 | 0.746 / 2.643 |
| shapes-four/js | 1.895 / 2.285 | 1.915 / 2.290 | 0.020 / 0.005 | 1.055 / 0.219 |
| shapes-four/rust | 2.030 / 2.320 | 1.940 / 2.220 | -0.090 / -0.100 | -4.433 / -4.310 |

Repeat timing: aquarium/js p95 delta 0.875 ms/frame; Repeat timing: aquarium/rust p50 delta 0.205 ms/frame; Repeat timing: aquarium/rust p95 delta 0.405 ms/frame; Inspect same-route image: aquarium-20k/native, round 2; Repeat timing: aquarium-20k/native p95 delta -0.080 ms/frame; Repeat timing: cubemap/rust p50 delta 0.285 ms/frame; Repeat timing: cubemap/rust p95 delta 0.360 ms/frame; Repeat timing: suzanne-3000/native p50 delta 0.365 ms/frame; Repeat timing: suzanne-3000/js p95 delta 0.165 ms/frame; Repeat timing: interactive-cubes/native p50 delta 1.390 ms/frame; Repeat timing: interactive-cubes/native p95 delta 0.415 ms/frame

对照 2（先 B 后 A）：

| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer/native | 2.955 / 3.655 | 2.910 / 3.330 | -0.045 / -0.325 | -1.523 / -8.892 |
| animometer/js | 29.950 / 32.095 | 29.840 / 31.075 | -0.110 / -1.020 | -0.367 / -3.178 |
| animometer/rust | 28.745 / 29.780 | 28.725 / 29.720 | -0.020 / -0.060 | -0.070 / -0.201 |
| animometer-attrib-256/native | 0.060 / 0.080 | 0.060 / 0.075 | 0.000 / -0.005 | 0.000 / -6.250 |
| animometer-attrib-256/js | 5.580 / 6.065 | 5.555 / 5.900 | -0.025 / -0.165 | -0.448 / -2.721 |
| animometer-attrib-256/rust | 5.665 / 6.065 | 5.700 / 6.075 | 0.035 / 0.010 | 0.618 / 0.165 |
| aquarium/native | 1.345 / 1.620 | 1.380 / 1.625 | 0.035 / 0.005 | 2.602 / 0.309 |
| aquarium/js | 4.935 / 5.565 | 4.930 / 6.320 | -0.005 / 0.755 | -0.101 / 13.567 |
| aquarium/rust | 5.120 / 5.820 | 4.980 / 5.735 | -0.140 / -0.085 | -2.734 / -1.460 |
| aquarium-20k/native | 3.745 / 4.000 | 3.745 / 3.970 | -0.000 / -0.030 | -0.000 / -0.750 |
| aquarium-20k/js | 72.510 / 74.960 | 65.090 / 66.785 | -7.420 / -8.175 | -10.233 / -10.906 |
| aquarium-20k/rust | 53.330 / 54.940 | 53.135 / 54.280 | -0.195 / -0.660 | -0.366 / -1.201 |
| cubemap/native | 0.610 / 0.800 | 0.590 / 0.730 | -0.020 / -0.070 | -3.279 / -8.750 |
| cubemap/js | 3.265 / 4.520 | 3.540 / 4.700 | 0.275 / 0.180 | 8.423 / 3.982 |
| cubemap/rust | 4.435 / 5.455 | 4.345 / 5.060 | -0.090 / -0.395 | -2.029 / -7.241 |
| suzanne-3000/native | 2.430 / 3.630 | 2.430 / 3.050 | 0.000 / -0.580 | 0.000 / -15.978 |
| suzanne-3000/js | 5.270 / 5.565 | 5.320 / 5.625 | 0.050 / 0.060 | 0.949 / 1.078 |
| suzanne-3000/rust | 5.160 / 5.800 | 5.190 / 5.575 | 0.030 / -0.225 | 0.581 / -3.879 |
| interactive-cubes/native | 4.235 / 5.910 | 4.505 / 6.095 | 0.270 / 0.185 | 6.375 / 3.130 |
| interactive-cubes/js | 5.355 / 5.925 | 5.230 / 5.780 | -0.125 / -0.145 | -2.334 / -2.447 |
| interactive-cubes/rust | 5.320 / 5.670 | 5.300 / 5.635 | -0.020 / -0.035 | -0.376 / -0.617 |
| shapes-four/native | 0.680 / 1.140 | 0.665 / 1.115 | -0.015 / -0.025 | -2.206 / -2.193 |
| shapes-four/js | 1.960 / 2.300 | 2.065 / 2.370 | 0.105 / 0.070 | 5.357 / 3.043 |
| shapes-four/rust | 1.960 / 2.230 | 2.035 / 2.365 | 0.075 / 0.135 | 3.827 / 6.054 |

Repeat timing: aquarium/js p95 delta 0.755 ms/frame; Repeat timing: interactive-cubes/native p50 delta 0.270 ms/frame; Repeat timing: shapes-four/js p50 delta 0.105 ms/frame

### Rust ①：入口优先窄标量记录

对照 1（先 A 后 B）：

| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer/native | 2.920 / 3.615 | 2.975 / 3.665 | 0.055 / 0.050 | 1.884 / 1.383 |
| animometer/js | 29.865 / 31.105 | 29.835 / 31.045 | -0.030 / -0.060 | -0.100 / -0.193 |
| animometer/rust | 28.755 / 29.930 | 26.120 / 27.635 | -2.635 / -2.295 | -9.164 / -7.668 |
| animometer-attrib-256/native | 0.060 / 0.070 | 0.060 / 0.080 | 0.000 / 0.010 | 0.000 / 14.285 |
| animometer-attrib-256/js | 5.555 / 5.915 | 5.540 / 5.915 | -0.015 / 0.000 | -0.270 / 0.000 |
| animometer-attrib-256/rust | 5.700 / 6.110 | 5.665 / 6.045 | -0.035 / -0.065 | -0.614 / -1.064 |
| aquarium/native | 1.375 / 1.530 | 1.360 / 1.530 | -0.015 / 0.000 | -1.091 / 0.000 |
| aquarium/js | 5.250 / 6.530 | 5.205 / 5.780 | -0.045 / -0.750 | -0.857 / -11.485 |
| aquarium/rust | 5.040 / 6.555 | 5.160 / 5.715 | 0.120 / -0.840 | 2.381 / -12.815 |
| aquarium-20k/native | 3.780 / 4.005 | 3.750 / 3.925 | -0.030 / -0.080 | -0.794 / -1.998 |
| aquarium-20k/js | 71.130 / 72.690 | 71.990 / 73.940 | 0.860 / 1.250 | 1.209 / 1.720 |
| aquarium-20k/rust | 53.140 / 54.310 | 52.105 / 53.345 | -1.035 / -0.965 | -1.948 / -1.777 |
| cubemap/native | 0.590 / 0.700 | 0.605 / 0.750 | 0.015 / 0.050 | 2.542 / 7.143 |
| cubemap/js | 3.310 / 4.695 | 3.680 / 4.715 | 0.370 / 0.020 | 11.178 / 0.426 |
| cubemap/rust | 4.415 / 5.135 | 4.635 / 5.665 | 0.220 / 0.530 | 4.983 / 10.321 |
| suzanne-3000/native | 2.460 / 3.885 | 2.440 / 4.045 | -0.020 / 0.160 | -0.813 / 4.118 |
| suzanne-3000/js | 5.365 / 5.640 | 5.285 / 5.565 | -0.080 / -0.075 | -1.491 / -1.330 |
| suzanne-3000/rust | 5.180 / 5.660 | 5.230 / 5.620 | 0.050 / -0.040 | 0.965 / -0.707 |
| interactive-cubes/native | 4.405 / 6.130 | 4.320 / 5.965 | -0.085 / -0.165 | -1.930 / -2.692 |
| interactive-cubes/js | 5.380 / 5.790 | 5.350 / 5.780 | -0.030 / -0.010 | -0.558 / -0.173 |
| interactive-cubes/rust | 5.235 / 5.625 | 5.545 / 6.235 | 0.310 / 0.610 | 5.922 / 10.844 |
| shapes-four/native | 0.750 / 1.260 | 0.670 / 1.125 | -0.080 / -0.135 | -10.667 / -10.714 |
| shapes-four/js | 1.930 / 2.320 | 2.040 / 2.325 | 0.110 / 0.005 | 5.699 / 0.216 |
| shapes-four/rust | 1.970 / 2.180 | 2.025 / 2.385 | 0.055 / 0.205 | 2.792 / 9.404 |

Repeat timing: animometer-attrib-256/native p95 delta 0.010 ms/frame; Inspect same-route image: aquarium-20k/native, round 1; Repeat timing: aquarium-20k/native p95 delta -0.080 ms/frame; Repeat timing: aquarium-20k/js p50 delta 0.860 ms/frame; Repeat timing: aquarium-20k/js p95 delta 1.250 ms/frame; Repeat timing: cubemap/rust p50 delta 0.220 ms/frame; Repeat timing: cubemap/rust p95 delta 0.530 ms/frame; Repeat timing: interactive-cubes/rust p95 delta 0.610 ms/frame; Repeat timing: shapes-four/native p50 delta -0.080 ms/frame; Repeat timing: shapes-four/native p95 delta -0.135 ms/frame; Repeat timing: shapes-four/js p50 delta 0.110 ms/frame; Repeat timing: shapes-four/rust p95 delta 0.205 ms/frame

对照 2（先 B 后 A）：

| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer/native | 3.050 / 4.345 | 2.935 / 3.630 | -0.115 / -0.715 | -3.770 / -16.456 |
| animometer/js | 29.925 / 31.125 | 30.015 / 31.265 | 0.090 / 0.140 | 0.301 / 0.450 |
| animometer/rust | 28.760 / 29.970 | 26.210 / 27.715 | -2.550 / -2.255 | -8.866 / -7.524 |
| animometer-attrib-256/native | 0.060 / 0.075 | 0.060 / 0.075 | 0.000 / 0.000 | 0.000 / 0.000 |
| animometer-attrib-256/js | 5.560 / 5.890 | 5.545 / 5.865 | -0.015 / -0.025 | -0.270 / -0.424 |
| animometer-attrib-256/rust | 5.660 / 5.990 | 5.680 / 5.980 | 0.020 / -0.010 | 0.353 / -0.167 |
| aquarium/native | 1.340 / 1.515 | 1.350 / 1.630 | 0.010 / 0.115 | 0.746 / 7.591 |
| aquarium/js | 5.335 / 7.055 | 4.945 / 5.570 | -0.390 / -1.485 | -7.310 / -21.049 |
| aquarium/rust | 5.190 / 6.080 | 5.185 / 5.780 | -0.005 / -0.300 | -0.096 / -4.934 |
| aquarium-20k/native | 3.735 / 3.940 | 3.690 / 3.945 | -0.045 / 0.005 | -1.205 / 0.127 |
| aquarium-20k/js | 70.995 / 72.655 | 71.970 / 73.670 | 0.975 / 1.015 | 1.373 / 1.397 |
| aquarium-20k/rust | 53.400 / 54.515 | 52.265 / 54.105 | -1.135 / -0.410 | -2.125 / -0.752 |
| cubemap/native | 0.610 / 0.745 | 0.610 / 0.765 | 0.000 / 0.020 | 0.000 / 2.685 |
| cubemap/js | 2.860 / 4.570 | 3.320 / 4.495 | 0.460 / -0.075 | 16.084 / -1.641 |
| cubemap/rust | 4.590 / 6.125 | 4.690 / 6.340 | 0.100 / 0.215 | 2.179 / 3.510 |
| suzanne-3000/native | 2.195 / 3.005 | 2.490 / 3.730 | 0.295 / 0.725 | 13.440 / 24.126 |
| suzanne-3000/js | 5.275 / 5.590 | 5.270 / 5.555 | -0.005 / -0.035 | -0.095 / -0.626 |
| suzanne-3000/rust | 5.185 / 5.710 | 5.120 / 5.505 | -0.065 / -0.205 | -1.254 / -3.590 |
| interactive-cubes/native | 4.615 / 6.220 | 4.035 / 5.765 | -0.580 / -0.455 | -12.568 / -7.315 |
| interactive-cubes/js | 5.280 / 5.675 | 5.300 / 5.715 | 0.020 / 0.040 | 0.379 / 0.705 |
| interactive-cubes/rust | 5.200 / 5.545 | 5.295 / 6.065 | 0.095 / 0.520 | 1.827 / 9.378 |
| shapes-four/native | 0.695 / 1.185 | 0.665 / 1.140 | -0.030 / -0.045 | -4.317 / -3.797 |
| shapes-four/js | 2.010 / 2.325 | 1.965 / 2.350 | -0.045 / 0.025 | -2.239 / 1.075 |
| shapes-four/rust | 1.935 / 2.220 | 2.025 / 2.285 | 0.090 / 0.065 | 4.651 / 2.928 |

Repeat timing: animometer/native p95 delta -0.715 ms/frame; Repeat timing: aquarium/native p95 delta 0.115 ms/frame; Inspect same-route image: aquarium-20k/native, round 2; Inspect same-route image: aquarium-20k/native, round 3; Repeat timing: aquarium-20k/js p50 delta 0.975 ms/frame; Repeat timing: aquarium-20k/js p95 delta 1.015 ms/frame; Repeat timing: cubemap/rust p50 delta 0.100 ms/frame; Repeat timing: interactive-cubes/native p50 delta -0.580 ms/frame; Repeat timing: interactive-cubes/native p95 delta -0.455 ms/frame; Repeat timing: interactive-cubes/rust p95 delta 0.520 ms/frame

### Rust ②：在标量分派内选窄记录

对照 1（先 A 后 B）：

| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer/native | 2.905 / 3.635 | 2.955 / 3.665 | 0.050 / 0.030 | 1.721 / 0.825 |
| animometer/js | 29.785 / 31.045 | 29.755 / 31.055 | -0.030 / 0.010 | -0.101 / 0.032 |
| animometer/rust | 28.835 / 29.990 | 26.680 / 28.170 | -2.155 / -1.820 | -7.474 / -6.069 |
| animometer-attrib-256/native | 0.055 / 0.070 | 0.060 / 0.075 | 0.005 / 0.005 | 9.091 / 7.143 |
| animometer-attrib-256/js | 5.545 / 5.955 | 5.535 / 5.930 | -0.010 / -0.025 | -0.180 / -0.420 |
| animometer-attrib-256/rust | 5.685 / 6.045 | 5.710 / 6.060 | 0.025 / 0.015 | 0.440 / 0.248 |
| aquarium/native | 1.380 / 1.640 | 1.365 / 1.605 | -0.015 / -0.035 | -1.087 / -2.134 |
| aquarium/js | 5.265 / 5.790 | 5.110 / 5.645 | -0.155 / -0.145 | -2.944 / -2.504 |
| aquarium/rust | 5.185 / 6.510 | 4.665 / 5.570 | -0.520 / -0.940 | -10.029 / -14.439 |
| aquarium-20k/native | 3.730 / 3.980 | 3.735 / 3.945 | 0.005 / -0.035 | 0.134 / -0.879 |
| aquarium-20k/js | 71.980 / 73.710 | 71.960 / 73.740 | -0.020 / 0.030 | -0.028 / 0.041 |
| aquarium-20k/rust | 53.160 / 54.405 | 52.340 / 53.570 | -0.820 / -0.835 | -1.543 / -1.535 |
| cubemap/native | 0.615 / 0.770 | 0.620 / 0.745 | 0.005 / -0.025 | 0.813 / -3.247 |
| cubemap/js | 3.395 / 4.865 | 2.970 / 4.795 | -0.425 / -0.070 | -12.518 / -1.439 |
| cubemap/rust | 4.530 / 5.415 | 4.475 / 5.405 | -0.055 / -0.010 | -1.214 / -0.185 |
| suzanne-3000/native | 2.350 / 3.525 | 2.170 / 3.520 | -0.180 / -0.005 | -7.660 / -0.142 |
| suzanne-3000/js | 5.335 / 5.635 | 5.335 / 5.580 | -0.000 / -0.055 | -0.000 / -0.976 |
| suzanne-3000/rust | 5.035 / 5.515 | 5.065 / 5.580 | 0.030 / 0.065 | 0.596 / 1.179 |
| interactive-cubes/native | 2.990 / 5.935 | 4.195 / 6.060 | 1.205 / 0.125 | 40.301 / 2.106 |
| interactive-cubes/js | 5.640 / 6.410 | 5.225 / 5.565 | -0.415 / -0.845 | -7.358 / -13.183 |
| interactive-cubes/rust | 5.230 / 5.610 | 5.230 / 5.580 | 0.000 / -0.030 | 0.000 / -0.535 |
| shapes-four/native | 0.720 / 1.200 | 0.695 / 1.185 | -0.025 / -0.015 | -3.472 / -1.250 |
| shapes-four/js | 1.905 / 2.330 | 2.030 / 2.415 | 0.125 / 0.085 | 6.562 / 3.648 |
| shapes-four/rust | 1.950 / 2.210 | 2.005 / 2.360 | 0.055 / 0.150 | 2.821 / 6.787 |

Inspect same-route image: aquarium-20k/native, round 1; Inspect same-route image: aquarium-20k/native, round 2; Repeat timing: aquarium-20k/native p95 delta -0.035 ms/frame; Repeat timing: interactive-cubes/native p50 delta 1.205 ms/frame; Repeat timing: shapes-four/js p50 delta 0.125 ms/frame

对照 2（先 B 后 A）：

| Scene / route | Before p50 / p95 | After p50 / p95 | Δ ms/frame | Δ % |
|---|---:|---:|---:|---:|
| animometer/native | 2.940 / 3.660 | 2.930 / 3.640 | -0.010 / -0.020 | -0.340 / -0.546 |
| animometer/js | 29.950 / 31.530 | 29.715 / 31.200 | -0.235 / -0.330 | -0.785 / -1.047 |
| animometer/rust | 28.920 / 30.300 | 26.675 / 28.480 | -2.245 / -1.820 | -7.763 / -6.007 |
| animometer-attrib-256/native | 0.060 / 0.080 | 0.060 / 0.075 | 0.000 / -0.005 | 0.000 / -6.250 |
| animometer-attrib-256/js | 5.565 / 6.005 | 5.555 / 5.920 | -0.010 / -0.085 | -0.180 / -1.415 |
| animometer-attrib-256/rust | 5.670 / 6.035 | 5.680 / 6.030 | 0.010 / -0.005 | 0.176 / -0.083 |
| aquarium/native | 1.345 / 1.665 | 1.335 / 1.485 | -0.010 / -0.180 | -0.743 / -10.811 |
| aquarium/js | 5.270 / 6.565 | 5.275 / 5.885 | 0.005 / -0.680 | 0.095 / -10.358 |
| aquarium/rust | 5.120 / 6.130 | 5.255 / 6.565 | 0.135 / 0.435 | 2.637 / 7.096 |
| aquarium-20k/native | 3.715 / 3.945 | 3.740 / 3.935 | 0.025 / -0.010 | 0.673 / -0.253 |
| aquarium-20k/js | 72.000 / 76.450 | 71.815 / 73.370 | -0.185 / -3.080 | -0.257 / -4.029 |
| aquarium-20k/rust | 53.340 / 54.730 | 52.285 / 53.525 | -1.055 / -1.205 | -1.978 / -2.202 |
| cubemap/native | 0.605 / 0.795 | 0.620 / 0.780 | 0.015 / -0.015 | 2.479 / -1.887 |
| cubemap/js | 3.380 / 4.620 | 3.480 / 4.975 | 0.100 / 0.355 | 2.959 / 7.684 |
| cubemap/rust | 4.460 / 5.280 | 4.425 / 5.170 | -0.035 / -0.110 | -0.785 / -2.083 |
| suzanne-3000/native | 2.380 / 3.235 | 2.380 / 3.805 | -0.000 / 0.570 | -0.000 / 17.620 |
| suzanne-3000/js | 5.310 / 5.570 | 5.215 / 5.690 | -0.095 / 0.120 | -1.789 / 2.154 |
| suzanne-3000/rust | 5.240 / 5.595 | 5.180 / 5.770 | -0.060 / 0.175 | -1.145 / 3.128 |
| interactive-cubes/native | 4.150 / 6.055 | 4.465 / 6.070 | 0.315 / 0.015 | 7.590 / 0.248 |
| interactive-cubes/js | 5.295 / 5.650 | 5.300 / 5.635 | 0.005 / -0.015 | 0.094 / -0.265 |
| interactive-cubes/rust | 5.430 / 6.055 | 5.555 / 6.225 | 0.125 / 0.170 | 2.302 / 2.808 |
| shapes-four/native | 0.675 / 1.165 | 0.665 / 1.160 | -0.010 / -0.005 | -1.481 / -0.429 |
| shapes-four/js | 2.010 / 2.330 | 1.965 / 2.355 | -0.045 / 0.025 | -2.239 / 1.073 |
| shapes-four/rust | 2.020 / 2.345 | 1.990 / 2.805 | -0.030 / 0.460 | -1.485 / 19.616 |

Repeat timing: aquarium/native p95 delta -0.180 ms/frame; Repeat timing: interactive-cubes/native p50 delta 0.315 ms/frame; Repeat timing: shapes-four/rust p95 delta 0.460 ms/frame

## 原始证据与候选恢复

Mini 主 checkout：`/Volumes/ExternalData/WORKSPACE/refral`。本文件是独立可读的审阅副本；未把数百 MB 的原始帧采样、截图与构建产物提交到 Git。该 checkout 下的 `artifacts/perf-investigation/mini-142/report.md` 有可点击的本地证据链接。同目录 `candidates.bundle` 同时保存三个候选，前置提交 `d2d06a8dab8680a776091e3a8398ada6e923d751`；SHA-256 `2f2b975a1d3f98aa116d0c445836cd4d462e72f208947899e565ef8a1edda1c4`。可用 `git bundle verify <bundle>`、`git bundle list-heads <bundle>` 核验，不必切换分支。
