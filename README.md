# tauri-eeg

<p align="center">
  <strong>专为认知神经科学与脑机接口（BCI）设计的科研级多模态情绪调控实验桌面系统</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Tauri-v2.0-24C8D8?style=flat-square&logo=tauri&logoColor=white" alt="Tauri v2" />
  <img src="https://img.shields.io/badge/React-18.3-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 18" />
  <img src="https://img.shields.io/badge/Rust-2021-DEA584?style=flat-square&logo=rust&logoColor=white" alt="Rust" />
  <img src="https://img.shields.io/badge/TypeScript-5.6-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/BIDS-Compatible-4c1?style=flat-square" alt="BIDS" />
  <img src="https://img.shields.io/badge/License-MIT-blue.style=flat-square.svg" alt="License" />
</p>

<p align="center">
  <a href="#-核心特性">核心特性</a> •
  <a href="#-系统架构">系统架构</a> •
  <a href="#-快速开始">快速开始</a> •
  <a href="#-硬件打标与事件规范">硬件打标</a> •
  <a href="#-离线数据分析">离线分析</a> •
  <a href="#-项目结构">项目结构</a> •
  <a href="#-文档导航">文档导航</a>
</p>

---

## 🌟 核心特性

- ⚡ **硬件事件打标**：专为 **BioSemi ActiveTwo** 系统量身定制，Rust 后端独占串口发送 8 位并行 TTL 脉冲，具备 8ms 硬件锁存与 $\ge 12\text{ms}$ 防粘包保护窗口。
- 🎬 **多模态实验范式管理**：标准化情绪诱发视频库（抑郁 / 焦虑 / 恐惧 / 平静），支持自然恢复、音乐调控与视频调控实验闭环。
- 📋 **心理测量全流程自动化**：效果评价按预选的焦虑、悲伤或恐惧目标，三个阶段各用一种问法评 1 题，比较诱发前、诱发后及条件后的变化。逐试次范式使用 SAM。
- 🧬 **实验记录与脑电核对**：按被试、访视、任务和运行编号预留 BDF 文件名。导出软件日志后，可对照 BDF 的 Status 通道生成事件表和区间表。文件命名参考 BIDS，完整 BIDS 数据集还需整理事件和采集元数据。
- 🛡️ **数据只读解耦与持久化**：脑电 BDF 生数据只读隔离，实验元数据采用本地嵌入式 **SQLite (WAL 模式)** 存储，保障科研数据真实性与可复现性。

---

## 🏛️ 系统架构

系统采用刺激呈现与脑电采集**物理隔离、时间同步**的经典双机协同拓扑：

```mermaid
flowchart LR
    subgraph Stimulus_PC ["刺激呈现电脑 (Stimulus PC)"]
        UI["tauri-eeg (React 18)"]
        Core["Rust 后端核心 (serialport)"]
        DB[("本地 SQLite (WAL)")]
        UI <--> Core
        Core --> DB
    end

    subgraph Hardware_Link ["同步链路"]
        TriggerCable["BioSemi USB Trigger Interface\n(115200 8N1 二进制单字节)"]
        Receiver["BioSemi USB Receiver\n(37-pin 并行接口)"]
        Core --> TriggerCable
        TriggerCable -->|8-bit TTL 脉冲| Receiver
    end

    subgraph Acquisition_PC ["采集电脑 (Acquisition PC)"]
        ADBox["ActiveTwo AD-box (电池供电)"]
        Fiber["双芯光纤 (电气隔离 / 50Hz 抗干扰)"]
        ActiView["ActiView 8.14 采集软件"]
        BDF[("原始 BDF 文件\n(EEG + Status 通道)")]
        
        ADBox -->|光纤信号| Fiber --> Receiver
        Receiver --> ActiView --> BDF
    end

    subgraph Analysis ["离线分析"]
        Audit["核对实验日志与 Status"]
        Tables["bdf_events.tsv 和 bdf_windows.tsv"]
        MNE["MNE 直接读取连续脑电"]
        FIF["可选的 FIF 注释和 EEG 分窗"]
        BDF -.->|只读| Audit
        Core -.->|实验日志| Audit
        Audit -->|核对通过| Tables
        BDF -.-> MNE
        Tables -.->|定位各段| MNE
        MNE -.->|一键归档或手动分窗| FIF
    end
```

---

## 🚀 快速开始

贡献代码可查阅[贡献指南](docs/contributing.md)。核对排练、正式实验或 BDF 结果时，见[实验验收](docs/verification.md)。

### 依赖环境

| 组件 | 推荐版本 | 说明 |
|---|---|---|
| **Node.js** | 推荐 24.x | 包含 lint 在内的工具链支持 20.19+（20.x）、22.13+（22.x）或 24 及以上。 |
| **pnpm** | $\ge 9.x$ | **必需**，统一的包管理器 |
| **Rust & Cargo** | $\ge 1.80$ (MSVC) | 桌面后端与串口通信编译 |
| **Visual Studio C++ Build Tools** | 2022 | 勾选“使用 C++ 的桌面开发” |
| **Edge WebView2 Runtime** | 最新稳定版 | Windows 界面渲染内核 |

### 安装与运行

```powershell
# 1. 克隆代码仓库并进入根目录
git clone https://github.com/fordelkon/tauri-eeg.git
cd tauri-eeg

# 2. 安装前端依赖（统一使用 pnpm）
pnpm install

# 3. 启动桌面应用开发模式（含 Rust 核心与串口支持）
pnpm tauri dev
```

> [!TIP]
> **纯前端调试模式**：运行 `pnpm dev` 可在浏览器中预览界面，但无法调用原生硬件串口与本地文件系统扫描。

### 构建与测试

```powershell
# 运行前端单元测试
pnpm test

# 运行 Rust 核心单元测试
cargo test --manifest-path src-tauri/Cargo.toml --lib

# 构建 Windows 安装程序 (.exe / .msi)
pnpm tauri build
```

---

## 开发与正式采集

`pnpm tauri dev` 可在实验设置中选择排练或正式采集。排练用于验证步骤、快速填写量表和跳过刺激。使用 `pnpm tauri build` 生成的桌面程序时，效果评价与逐试次范式均执行正式采集，首次使用需在采集电脑上选择并验证素材库。

两种构建都保留触发盒连接、测试码 254、ActiView 保存确认和实验中止。正式采集出现不适或播放故障时可中止本次运行，日志保留实际完成的阶段。[操作与验收](docs/verification.md)

## 🔌 硬件打标与事件规范

### 1. 串口通信配置

- **波特率**：`115200 bps` | **数据位**：`8` | **停止位**：`1` | **校验**：`None` | **流控**：`None`
- **传输格式**：单字节二进制数 `[code]`（值域：$1 \sim 255$）。禁止发送包含换行符的 ASCII 字符串。
- **保护机制**：硬件脉冲宽度为 8ms，后端施加 **$\ge 12\text{ms}$ 安全调度间隔**，避免连续事件粘包。

### 2. 常用核心事件编码速查

完整事件定义参考 [biosemi_events_v1](docs/biosemi-trigger-implementation.md)：

| 码值 (十进制) | 标识符 (`event`) | 说明 |
|:---:|:---|:---|
| **1** | `depression_video_start` | 抑郁诱发视频第一帧有效渲染 |
| **2** | `anxiety_video_start` | 焦虑诱发视频第一帧有效渲染 |
| **5** | `fear_video_start` | 恐惧诱发视频第一帧有效渲染 |
| **10** | `induction_video_end` | 情绪诱发视频播放结束 |
| **31 / 32** | `music_regulation_start / end` | 音乐调控窗口开始 / 结束 |
| **41 / 42** | `video_regulation_start / end` | 视频调控窗口开始 / 结束 |
| **51 / 52** | `natural_recovery_start / end` | 自然恢复静息十字开始 / 结束 |
| **60 / 61** | `run_start / run_end` | 正式实验生命周期起止 |
| **70 / 71** | `pre_scale_start / submit` | 诱发后基线量表开始 / 提交 |
| **72 / 73** | `post_scale_start / submit` | 调控后量表开始 / 提交 |
| **254** | `trigger_test` | 链路连通性硬件测试码 |

---

## 📊 离线数据分析

[从 BDF 切段倒推诱发、视频和音乐调控设计](docs/eeg-acquisition-study.md)整理了采集单位、量表位置、Trigger 版本与数据划分依据。

**多轮视频与音乐调控**。在「实验设置 → 选择实验 → 效果评价 → 研究者配置」选择「多轮 / 多素材」，再选调控条件和视频或音乐。支持 1–6 轮，逐轮完整播放 1–3 段诱发视频，调控时长均分给 1–12 段不重复素材。素材不足或时长不够时会在开始前提示。每轮三次自评、一次运行、单独确认 BDF。详见[多轮流程](docs/formal-session-protocol.md#多轮与多素材)。

### Trigger 链路测试与正式 EEG 采集

Trigger 链路测试验证“应用 → 触发盒 → BioSemi → BDF Status”的事件是否保存。可按 [BioSemi 操作说明](docs/biosemi-operation.md)进行空载测试，也可运行完整流程测试。测试时使用发送 Trigger 的模式，排练模式不发送流程硬件事件。测试记录应注明用途，与正式被试数据分开保存。

打标验收检查以下内容：

- BDF 能正常读取，包含 Status 通道。
- Status 低 8 位事件码的次数、顺序与测试计划一致，无缺失或重复；完整核对时再与导出的 `events.tsv` 中有硬件码的事件逐条匹配。
- 事件时间点、阶段时长与计划一致；脉冲之间恢复为 0。以 BDF 样本位置为准，脉冲宽度允许采样量化差异。
- 完整流程包含运行开始 `60` 与正常结束 `61`。单独测试码 `254` 只验证测试脉冲，不能代替完整流程验收；另存短测试 BDF 时，流程 BDF 无需包含 `254`。

测试采集中的大幅 EEG 偏置、跳变或未连接通道，不作为 Trigger 打标失败的依据。正式 EEG 分析仍需单独完成电极状态、参考、坏导联与伪迹检查。成功读取或打标通过，也不能证明情绪诱发有效。

BDF 事件时间只表示硬件标记在采样时间轴上的位置。屏幕亮起或声音实际输出相对 Trigger 的延迟，需要另外测量，不能据此宣称微秒级刺激同步精度。

### 按 Session 组织重复测量

在「实验设置 → 效果评价」选择访视，按三情绪 × 三条件查看进度。自然恢复基线、视频调控、音乐调控各做一次时，每种情绪 3 项，完整访视 9 项。同一访视补测使用新的 run 编号。下一次完整测量请主动新建 Session。

先逐次核验并归档，再到「实验设置 → 实验归档」生成 Session 汇总。打开 `derivatives/账号或被试/ses-01/summary/index.html` 查看缺项和质控结果。账号与被试不同会多一层目录。详见[Session 操作速查](docs/biosemi-operation.md#session-操作速查)和[数据使用指南](docs/eeg-data-guide.md#3-汇总一个-session)。

### 一键核验并归档

个人校准、独立诱发、音乐调控、视频调控和自然恢复共用同一套归档流程。每轮正式实验完成后，在 ActiView **停止保存**，再到结果页点击 **核验并归档**。历史运行也可在「实验设置 → 实验归档」展开对应记录操作。改名、移动或分卷时先选中全部 BDF，按实际采集顺序排列，在对话框内点击同名按钮。

应用自动核对标记、保存实验日志和区间表。核对通过且所有区间完整时，在本机生成 MNE 持续注释和 2 秒 EEG 分窗。结果页显示归档路径、标记数和分析状态。首次使用请按[本机分析环境](docs/biosemi-operation.md#本机分析环境)准备依赖。归档过程不会自动下载软件或上传数据。

例如账号和被试均为 `sub-001`，悲伤诱发后的音乐调控第一轮按下列结构保存。账号与被试不同、旧版目录和测试数据的处理见[EEG 数据使用指南](docs/eeg-data-guide.md)。

```text
桌面/EEG数据集/
├── sub-001/ses-01/eeg/task-effectmusic_acq-depression_run-01/          原始 BDF
└── derivatives/sub-001/ses-01/task-effectmusic_acq-depression_run-01/  日志、核对报告与 TSV
    └── mne/                                                            FIF、窗口索引与统计
```

重复操作会新增 `-rev-02` 等同级目录，原始 BDF 和已有归档保持不变。详见[归档目录、失败处理与手动导出](docs/biosemi-operation.md#完成后关联-bdf-并核对日志)。

### 用 MNE 读取 BDF 并核对事件

**请保留 ActiView 保存的所有原始 BDF 分卷和对应的实验日志。** MNE 可以直接读取 BDF。关联后点击「导出实验日志」，应用只读核对 Status。通过核对后，`bdf_events.tsv` 给出每个硬件标记的位置，`bdf_windows.tsv` 给出每段刺激的范围。两张表都不含脑电波形。详见[文件与核对规则](docs/biosemi-operation.md#完成后关联-bdf-并核对日志)。

- **查看完整波形或提取整段刺激**：按[直接读取 BDF 的示例](docs/biosemi-mne-segmentation.md#直接读取-bdf-中的整段脑电)操作，无需生成 FIF。
- **反复使用固定长度的 EEG 窗口**：直接打开归档中的 `mne/`。需要更换窗长或对以前导出的日志补做分析时，参见[单独运行分窗脚本](docs/biosemi-mne-segmentation.md#从导出文件到-mne)。

### 按实验条件核对事件序列

单素材效果评价 run 的正常事件序列如下。`E` 为目标情绪的诱发码，抑郁为 `1`、焦虑为 `2`、恐惧为 `5`。多素材方案每段重复对应的起止码对，用日志中的阶段实例与素材 ID 区分。

| 条件 | 正常事件码顺序 |
|---|---|
| 自然恢复 | `60 → E → 10 → 70 → 71 → 51 → 52 → 72 → 73 → 61` |
| 音乐调控 | `60 → E → 10 → 70 → 71 → 31 → 32 → 72 → 73 → 61` |
| 视频调控 | `60 → E → 10 → 70 → 71 → 41 → 42 → 72 → 73 → 61` |

根据各阶段开始和结束事件的样本位置计算时长，再与本次 run 的配置、素材时长和日志核对。逐试次范式使用不同序列，见 [正式 Session 流程](docs/formal-session-protocol.md)。发生暂停、中止或播放故障时，按实际事件与日志核对，不能强行匹配正常完成序列。

诱发前自评的打开和提交仅写软件日志。“基线条件”指自然恢复对照，前测 `baseline` 指诱发后、条件执行前的量表。若研究需要刺激前静息基线，应按对应范式采集并核对其独立标记。

---

## 📁 项目结构

```text
tauri-eeg/
├── src/                        # 前端应用源码 (React + TypeScript)
│   ├── components/             # 通用 UI 组件 (向导、量表、视频播放器)
│   ├── pages/                  # 业务页面 (实验设置、流程执行、记录管理)
│   ├── experiment/             # 实验准备、IPC 与记录
│   └── paradigm/               # 逐试次范式与执行状态
├── src-tauri/                  # 桌面后端源码 (Rust)
│   ├── src/                    # 串口控制、SQLite 数据库驱动、IPC 命令处理
│   ├── Cargo.toml              # Rust 依赖声明
│   └── tauri.conf.json         # Tauri 2 配置文件
├── docs/                       # 详细设计与实验 SOP 文档库
├── music-service/              # (可选) 本地 AI 音乐生成微服务
├── video_paradigm/             # 标准化实验视频素材库
└── tests/                      # 单元测试与 E2E 冒烟测试套件
```

---

## 📚 文档导航

- 📖 [实验标准操作规程 (SOP)](docs/biosemi-operation.md) — 5 步向导使用、电极偏置检查与实验全流程说明。
- ⚡ [硬件打标与串口实现规范](docs/biosemi-trigger-implementation.md) — FTDI 驱动配置、时钟锁存机制与异常恢复。
- 🧪 [实验范式与电生理协议](docs/paradigm-protocol.md) — 诱发-恢复-调控设计、洗脱期及注视十字规范。
- 📊 [效果评价量表](docs/momentary-assessment.md) — 三时点单题填写与结果解读。[逐试次 SAM](docs/scale-instruments.md)。
- 🎞️ [视频素材库技术要求](docs/video-library-requirements.md) — 编码格式、色彩空间与时长校验规范。

---

## 🛠️ 常见问题排查 (Troubleshooting)

<details>
<summary><strong>1. COM 端口提示“拒绝访问 (Access Denied)”</strong></summary>

- **原因**：端口被多开的 `tauri-eeg` 实例或串口调试软件占用。
- **解决**：打开任务管理器结束所有残留的 `tauri-eeg.exe` 进程，重新插拔触发盒 USB，重启应用后重新连接。
</details>

<details>
<summary><strong>2. ActiView 偏置电压（Offset）大面积报红 (> 50mV)</strong></summary>

- **原因**：CMS 或 DRL 电极接触不良，导致共模反馈回路断开。
- **解决**：**优先重新处理 CMS 与 DRL 电极孔**，补注导电膏并轻柔按摩打圈，确认 `CM in Range` 绿灯常亮后再调节其他通道至绿色区间（$< 20\text{mV}$）。
</details>

<details>
<summary><strong>3. Python 读取 Status 轨道出现 65280 等异常巨额码值</strong></summary>

- **原因**：未屏蔽 Status 轨道的高 16 位状态字。
- **解决**：在 `mne.find_events` 中添加 `mask=0x0000FF`（十六进制掩码）或 `mask=255`。
</details>

<details>
<summary><strong>4. 实验设置向导第 4 步无法点击下一步</strong></summary>

- **原因**：未在 ActiView 中启动 BDF 保存或未手动勾选状态确认框。
- **解决**：生成 BIDS 文件名并在 ActiView 中点击 `Start File` 开始保存，随后勾选“我已在 ActiView 启动本次 BDF 保存”。
</details>

---

## 📄 许可证

本项目基于 [MIT License](https://opensource.org/licenses/MIT) 开源发布。
特别感谢 [BioSemi](https://www.biosemi.com/) 提供的硬件生态支持与 [MNE-Python](https://mne.tools/) 社区。
