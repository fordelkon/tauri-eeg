# EEG 数据使用指南

适用于 tauri-eeg 的「效果评价」。开始前请先读[采集操作手册](biosemi-operation.md)，需要调整分窗或从原始波形重建阶段时参见[MNE 切段说明](biosemi-mne-segmentation.md)。下列文件名是新版示例。旧数据沿用原有路径，不需要改名。

## 1. 从账号找到被试

默认根目录为桌面的 `EEG数据集`。登录账号表示记录归属，被试 ID 表示本次采集对象。先核对两者，再打开访视目录。以下示例均用账号 `sub-001`。

| 被试 ID | 原始目录（相对根目录） | 归档目录（相对根目录） |
|---|---|---|
| sub-001 | `sub-001/ses-01/eeg/` | `derivatives/sub-001/ses-01/` |
| sub-01 | `sub-001/sub-01/ses-01/eeg/` | `derivatives/sub-001/sub-01/ses-01/` |

前导零是编号的一部分。输入 `sub-01` 和 `sub-001` 得到不同被试。导入表格时将被试列按文本读取。若实际为同一人，由研究者核对原始登记后建立单独的编号对照表，保留原 ID、账号、runId 和核对依据。不要直接移动文件、删除前导零或批量覆盖历史记录。建议新被试统一使用三位数字。

## 2. 根据任务、情绪和用途找文件

每次运行有独立目录。原始目录下面是 BDF，归档目录下面是同名任务的清单、事件表和分窗结果。下表是正式采集的首次预留例子。

| 目标情绪 | 自然恢复基线 | 视频调控 | 音乐调控 |
|---|---|---|---|
| 焦虑 | task-effectbaseline_acq-anxiety_run-01 | task-effectvideo_acq-anxiety_run-01 | task-effectmusic_acq-anxiety_run-01 |
| 悲伤（抑郁类素材） | task-effectbaseline_acq-depression_run-01 | task-effectvideo_acq-depression_run-01 | task-effectmusic_acq-depression_run-01 |
| 恐惧 | task-effectbaseline_acq-fear_run-01 | task-effectvideo_acq-fear_run-01 | task-effectmusic_acq-fear_run-01 |

以被试 `sub-01`、悲伤诱发、音乐调控为例，正式文件名为 `sub-01_ses-01_task-effectmusic_acq-depression_run-01_eeg.bdf`。这里的 depression 表示素材类别，评分目标为悲伤，不能据此推断诊断。

- **重复采集**。同账号、被试、访视、任务、情绪和用途下再次预留，编号增加。主动重新预留也会占用编号。不同条件的 run-01 不能直接认定为一组配对记录。
- **空载联调**。在正式打标的效果评价中，将「数据用途」选为「空载联调 · 排除统计」。目录和文件名中的标签变成 `acq-depressiontest` 等。仍发送真实触发、保存量表并允许单轮归档。核对 `manifest.json` 的 `run.hardwareTest` 是否为 true。
- **短测试**。文件名含 `acq-triggercheck`，和随后运行的文件可在同一目录。只检查测试码 254，排除出实验分析。
- **旧数据**。早期目录缺少 acq，可能仍以 `task-effectmusic_run-01` 命名。用清单核对情绪与条件。没有 hardwareTest 标志的旧空载记录不会自动排除，务必依据当日记录建立排除清单。
- **归档重试**。同一个 run 可能有 `-rev-02` 等多份归档，保留原件。以 runId 去重，并记录采用的核验通过版本。缺少预留信息的历史归档还可能落在 `ses-unknown`。

## 3. 分析前按顺序核对

1. 打开 `manifest.json`。核对 `run.userId`、`subjectId`、`runId`、`status`、`mode`、`hardwareTest`、`emotion` 和 `condition`。纳入完成的正式被试记录，排除排练、中止、空载、练习和不确定用途的记录。保留排除理由。
2. 先按 condition 分类。`natural_recovery` 是自然恢复，旧清单即使残留 `method=music` 也仍为基线。仅在 `regulation` 下再按 method 区分 video 与 music。缺失手段时复核现场记录和触发码。
3. 打开 `bdf_audit.json`。要求 `readComplete=true`、`summary.matched=true`，核对 observed、expected 和 `skippedCrossFileWindows`。有跨卷跳过区间时不要把缺段当作零时长。若没有区间表或 FIF，先查归档提示。
4. 根据 `bdf_events.tsv` 查看每个脉冲，结合 `bdf_windows.tsv` 的 trial_type、media_id、onset 和 duration 选段。事件与刺激的物理输出之间可能有延迟，若研究需要精确时间，另做光电或音频同步验证。
5. `events.tsv` 是软件日志，含不发硬件码的事件。自评和刺激用 runId 关联，避免用文件修改时间或目录排序配对。多轮方案按 seriesId、轮次和片段再细分。

| 单轮事件 | 码值 | 使用方式 |
|---|---|---|
| 整轮 | 60 → 61 | 定位运行，文件还可能含运行前后的空白 |
| 诱发 | 焦虑 2、悲伤 1、恐惧 5 → 10 | 使用对应诱发开始码到结束码 |
| 诱发后评分 | 70 → 71 | 从 71 到条件开始的间隔单列为准备时间 |
| 自然恢复、视频、音乐 | 51 → 52、41 → 42、31 → 32 | 依据条件起止码测量实际持续时间 |
| 条件后评分 | 72 → 73 | 核对提交后是否收到 61 |

单轮通常有 10 个非零硬件码。诱发前 T0 的两个事件只在软件日志中。多素材方案须按本轮事件清单逐项匹配，不应强制套用 10 个码。

## 4. 使用评分与 MNE 结果

- **评分**。清单中的 scales 包含三次记录。T0、T1、T2 分别是诱发前、诱发后和条件后。报告中的 baseline 对应 T1，和自然恢复基线条件是不同概念。诱发变化为 T1 − T0，条件变化为 T2 − T1。三次问法不同，变化值只用于探索性比较。
- **导出**。效果历史保留每轮已完成的非联调正式记录。批量评分 CSV 按被试、目标情绪、条件及手段保留最近一次，无法替代所有重复测量。需要全部轮次时逐个读取归档并保留 runId。旧数据缺失联调标志可能占用“最近一次”，请回到原始归档筛选。单次报告可以显式导出联调数据，检查 JSON 的 hardwareTest 或 CSV 的 hardware_test。不同账号可能有相同编号，合并前核对归属。
- **连续脑电**。保留各卷原始 BDF。持续注释位于 `mne/part-01-annot.fif`，原始 BDF 和注释需配套使用。
- **固定窗口**。先读 `mne/summary.json` 中的采样率、eeg_channels、excluded_channels、窗长和窗数，再用 `mne/epochs.tsv` 逐窗索引 `part-01-epo.fif`。分卷文件分别对应各自的索引。评分期、准备间隔和不足一窗的尾段不应拼接成刺激窗。
- **核算示例**。1024 Hz、64 EEG、2 秒窗，每个窗口每通道 2048 点。若诱发约 75 秒、条件略多于 60 秒，可得到 37 + 30 = 67 个窗。按真实采样点取整，略短于 60 秒可能只有 29 个完整窗。传感器与 Status 不计作 EEG 通道。训练和验证数据宜按被试分组，避免同一被试的相邻窗口出现在不同集合。

## 5. 交接清单

保留原始 BDF、完整归档目录、素材索引、被试编号对照、排除清单和版本信息。若额外清洗、改参考、滤波或剔除坏段，另存处理结果和参数，不覆盖采集原件。完成标记核验仅说明事件序列匹配，电极质量、异常波形和被试行为仍须独立检查。
