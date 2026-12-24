# 视频与音乐调控的 BioSemi 打标和 MNE 切段

**ActiView 保存的 BDF 是原始连续记录。MNE 可以直接读取它。** 正式实验结束并在 ActiView 停止保存后，点击[核验并归档](biosemi-operation.md#完成后关联-bdf-并核对日志)。应用自动核对标记、导出日志，在区间完整且本机环境可用时生成 FIF。单独点击「导出实验日志」仍只导出日志及核对文件。两种路径均只读原始 BDF。

打开数据前先按[数据使用指南](eeg-data-guide.md)核对被试编号、情绪、任务和用途，按 runId 排除空载联调及重复归档。旧清单缺少 hardwareTest 字段时需要人工核对。

## 按 Session 使用多个归档

在单轮核验和分窗完成后，点击「生成 Session 汇总」。`summary/eeg_windows_index.tsv` 将通过归档检查的运行中已保存的窗口指回原始归档。先用 `run_id` 与 `repeated_measures.csv` 对应，再用 `file_index`、`epoch_index` 定位该卷内的窗口。`start_sample` 和 `stop_sample_exclusive` 采用左闭右开区间，分卷后不能直接相加。汇总不会合并不同访视的采样时间轴。详见[访视汇总](eeg-data-guide.md#3-汇总一个-session)和[质控后可用时长](eeg-data-guide.md#53-怎样确定最终可用时长)。

## 应该保留和打开哪些文件

| 想做什么 | 打开哪些文件 | 文件里有什么 |
|---|---|---|
| 复查整场采集、重做参考或更换窗长 | 原始 `*.bdf`，分卷时保留全部文件 | 连续 EEG、Status 和本次保存的辅助通道，包括刺激之间的空档 |
| 核对某一轮实际收到了哪些 Trigger | `bdf_audit.json`、`bdf_events.tsv` | 文件路径和卷序、核对结果、码值、采样点和脉宽 |
| 取出某段完整音乐或视频 | `bdf_windows.tsv` 和对应的 BDF | TSV 每行给出条件、素材和起止样本，脑电波形从 BDF 读取 |
| 查软件时序、试次或自评 | `manifest.json`、`events.tsv`、`trials.json` | 应用记录的事件、上下文和量表信息，含不发送硬件码的事件 |
| 读取已分好的波形、按阶段计算频谱 | `part-01-epo.fif` | 选定 EEG 通道的等长窗口、采样率、窗起点和阶段类别，可独立读取 |
| 把窗口对应到素材、试次和评分 | `epochs.tsv`、`manifest.json` 或评分汇总表 | 用卷号与卷内窗序号定位，再按运行编号关联 |
| 查看各阶段持续时间 | `part-01-annot.fif` | 注释的起点、时长和名称，文件中没有 EEG 波形 |

归档时保留原始 BDF 和整份实验日志导出目录。FIF 可以用相同的输入、脚本版本和窗长重新生成。**不要用分窗 FIF 替代 BDF 备份**，它没有完整的 Status、辅助通道、量表期间的波形和各段不足一窗的尾部。若已手工编辑注释或剔除坏段，还要单独保存这些修改。一键结果保存在[桌面 EEG数据集 下的 derivatives 目录](biosemi-operation.md#归档目录和异常处理)。

## 直接读取 BDF 中的整段脑电

只查看连续波形和触发码时，参见[单个 BDF 的读取示例](biosemi-operation.md#用-mne-读取-bdf-并核对事件)。要按素材提取脑电，先[关联 BDF 并导出实验日志](biosemi-operation.md#完成后关联-bdf-并核对日志)，确认报告对应本次采集。

下面的 Python 示例在含 `bdf_audit.json` 的导出目录中运行。它按卷读取每段刺激的完整区间，只在内存中取数，不生成 FIF。示例以单个通道 `A1` 为例，运行前请按实际电极名称调整 `picks`。适用于原始文件未变动、各通道同采样率的情况。

```python
import csv
import json
from pathlib import Path

import mne

audit = json.loads(Path("bdf_audit.json").read_text(encoding="utf-8"))
if not audit["readComplete"] or not audit["summary"]["matched"] or audit["skippedCrossFileWindows"]:
    raise ValueError("请先检查 BDF 核对结果和跨卷区间")

with Path("bdf_windows.tsv").open(encoding="utf-8", newline="") as f:
    windows = list(csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE))

picks = ["A1"]
labels = {"induction", "music_regulation", "video_regulation", "natural_recovery"}
for i, path in enumerate(audit["filePaths"], start=1):
    with mne.io.read_raw_bdf(path, preload=False) as raw:
        fs = raw.info["sfreq"]
        if any(ch["hz"] != fs for ch in audit["files"][i - 1]["channels"]):
            raise ValueError("通道采样率不同，请先按时间对齐")
        for row in windows:
            if int(row["file_index"]) != i or row["trial_type"] not in labels:
                continue
            start = int(row["start_status_sample"])
            stop = int(row["stop_status_sample_exclusive"])
            if row["run_id"] != audit["runId"] or not 0 <= start < stop <= raw.n_times:
                raise ValueError("运行编号或区间边界不符")
            data = raw.get_data(picks=picks, start=start, stop=stop)
            print(i, row["trial_type"], row["media_id"], data.shape, (stop - start) / fs)
```

`data` 是当前一段的波形，形状为「通道数 × 样本数」，EEG 单位为伏。循环每次取一段，整段时长为 `(stop - start) / fs` 秒。每卷都从样本 0 计数。若已裁剪或重采样，必须重新换算索引。示例使用已有的核对结果，重新检查每个脉冲可用下文的[分窗脚本](#从导出文件到-mne)。

## 起止脉冲怎样变成持续标签

一首音乐从第 1 秒播放到第 61 秒。下面只看 Status 的低 8 位。

```text
                    1 s                               61 s
硬件事件      0 ──── 31 ── 0 ───────────────────────── 32 ── 0
分析区间            [          music_regulation         )
2 秒窗              [ 1,3 ) [ 3,5 ) …          [ 59,61 )
```

31 回到 0 表示开始脉冲结束。要取整段音乐，用 31 的上升沿到 32 的上升沿，**包含开始样本，排除结束样本**。2048 Hz 下取 `[2048, 124928)`，共 122880 个样本。如果分类需要逐点标签，就给这段样本赋同一个条件值，其余时间保持独立标签或标为未纳入。原始 BDF 保持不变。

在 MNE-Python 1.13.2 中用合成 Status 比较了三种表示。采样率为 2048 Hz，短脉冲为 16 个采样点，另有高位变化，使用 `mask=0xFF`、`consecutive=True` 和 `output="onset"`。

| 低 8 位的变化 | 提取结果 | 结束点的来源 |
|---|---|---|
| 开始发 31，结束发 32，分别回零 | 2 个事件 | 32 的起点 |
| 31 保持 60 秒，最后归零 | 1 个开始事件 | 看 `output="step"` 的 31→0 跳变 |
| 每秒发一次 31，每次回零，共 60 次 | 60 个开始事件 | 单凭这些事件无法确定实际结束点 |

同样验证了视频 41/42。两组起止码都可离线切出 30 个完整的 2 秒窗。这里的 2 秒只演示切法，分析窗长应随研究问题和目标频段确定。合成结果无法证明本机触发盒脉宽或播放延迟。

## 设备、公开实验与数据规范

- [BioSemi USB Trigger Interface](https://www.biosemi.com/faq/USB%20Trigger%20interface%20cable.htm) 收到一个字节后并行输出 8 位，默认约 8 ms 后自动回零。[USB-C 版可配置脉宽](https://www.biosemi.com/faq/USB_Trigger_interface_ProgramPulseLength.htm)，旧 micro-USB 版固定。接收器可以[逐样本记录持续电平](https://www.biosemi.nl/forum/viewtopic.php?t=161)，但持续电平需要相应的输出模式、复位和解析协议。保持同一码还会掩盖相邻同类素材的分界。
- [MAHNOB-HCI 手册 §2.3，第 5 页](https://mahnob-db.eu/hci-tagging/media/uploads/manual.pdf#page=5) 用两次 0→16 的上升沿区分视频起止。该数据集按顺序区分两端。本项目用不同码，漏掉一端时更容易发现。
- [BMJ Open 的音乐干预试验方案，第 5 页](https://bmjopen.bmj.com/content/bmjopen/15/6/e094784.full.pdf#page=5) 计划用 BioSemi 连续采集，通过人工触发区分 1 分钟基线、音频干预和干预后 1 分钟。该方案支持按阶段分析，无法证明人工打标的时序精度。
- [PLOS ONE 的音乐、舞蹈与视听研究](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0196065) 在 BioSemi 数据中标记每次试验的开始和结束，试次长 15–63 秒，分析用 5 秒窗。论文未规定通用码值或脉宽。
- [SparrKULee 连续语音数据集](https://www.mdpi.com/2306-5729/9/8/94) 在刺激设备端为音频生成同步轨，每秒以及首尾打脉冲，另表记录刺激身份。这能为连续声学对齐提供时间参照。由界面定时重复发送条件码无法测出扬声器的实际延迟。
- [BIDS 事件规范](https://bids-specification.readthedocs.io/en/stable/modality-agnostic-files/events.html) 允许整个长区间用一行 `onset`、`duration` 表达，时间以本文件首个存储样本为零点，单位为秒。BIDS 规定数据表示，未要求某种硬件波形。项目的 `events.tsv` 是软件日志，不能直接当作 BIDS 事件表。

## 本项目怎样配对

| 效果评价阶段 | 开始码 | 结束码 | 区间表中的 trial_type |
|---|---|---|---|
| 情绪诱发视频 | 抑郁 1、焦虑 2、恐惧 5 | 10 | `induction` |
| 音乐调控 | 31 | 32 | `music_regulation` |
| 视频调控 | 41 | 42 | `video_regulation` |
| 自然恢复 | 51 | 52 | `natural_recovery` |

码值来自[本项目的正式流程](formal-session-protocol.md#42-触发码时间线)。71 到 31 之间可有选曲和预载，不能算进音乐。效果评价的 70/71 是量表，不能当作静息 EEG。调控期间的条件标签也不能证明被试此时确实处于某种情绪。

- 单素材循环只标整个条件。无法从这一对码还原每次循环起点。
- 多素材每段独立配对。例如 `31,32,31,32` 生成两行，结合 `run_id`、`segment_index` 和 `media_id` 识别曲目，不把换曲空档纳入音乐。若目标是整轮调控，可在分析时汇总各段。
- [多素材播放器](../src/pages/home/effectSequencePlayback.ts) 允许素材提前不足 500 ms 结束后等到预定边界。若分析实际有声时间，检查 `manifest.json` 中对应结束事件的 `details.media.heldMs`、`positionMs` 和 `reason`，将有等待的片段标出。软件记录不能替代实测声画。

## 从导出文件到 MNE

**一键归档已生成 `mne/summary.json` 时，无需再执行命令。** 桌面端使用内嵌脚本，默认每窗 2 秒。例如 75 秒视频的注释覆盖 75 秒，分窗文件包含 37 个完整窗，最后 1 秒保留在 BDF 中。

以下命令适用于旧导出、环境恢复后补做分析或更换窗长。桌面端运行时使用编译时嵌入的 `segment.py` 和 `audit.py`。修改脚本后需要重新构建桌面端，命令行则直接读取仓库中的脚本。

按[采集操作](biosemi-operation.md)停止保存、关联同一轮的 BDF、导出实验日志。先检查 `bdf_audit.json` 的 `readComplete`、`summary.matched` 和 `skippedCrossFileWindows`。核对文件归属与片段数。[项目回读逻辑](../src-tauri/src/experiment/bdf_audit.rs)会拒绝额外码、漏码、相邻非零码未回零等情况。跨卷区间可能被跳过，即使序列匹配也要另查。

在项目根目录执行，替换第一行的目录。输入是包含 `bdf_audit.json`、`bdf_events.tsv`、`bdf_windows.tsv` 的文件夹。保留报告中原 BDF 的本地路径，移动 BDF 后请重新关联导出。

```powershell
$export = '.\experiment-本次运行'
uv run tools/eeg/segment.py $export
```

[工具入口](../tools/eeg/segment.py)使用 Python 3.12 或更高版本，脚本声明了 MNE 1.13.2 和 NumPy 依赖。首次运行 uv 会准备独立环境。已安装这些依赖时也可以用 `python tools/eeg/segment.py $export`。默认结果在导出目录下新建的 `mne` 中，不覆盖已有结果。另做 5 秒窗时运行 `uv run tools/eeg/segment.py $export --seconds 5 --output "$export\mne-5s"`。

| 结果 | 如何使用 |
|---|---|
| `part-01-annot.fif` | 用 `mne.read_annotations` 加载持续标签，保留量表、提示和原有注释 |
| `part-01-epo.fif` | 用 `mne.read_epochs` 加载完整 EEG 窗口。该卷没有保留下来的完整窗时不生成 |
| `epochs.tsv` | 按 `file_index` 和卷内从 0 开始的 `epoch_index` 对应 FIF，记录半开区间、轮次、素材、试次和质量信息 |
| `summary.json` | 逐卷检查 EEG 与排除通道列表、脉宽、最短回零间隔、每段完整窗数、不足一窗的尾部样本数和 MNE 排除的窗数 |

在 `mne/` 结果目录中读取第一卷。以下两种文件可以分别读取。示例按阶段统计实际保存时长，不需要打开 BDF。

```python
from pathlib import Path

import mne

if Path("part-01-annot.fif").is_file():
    annotations = mne.read_annotations("part-01-annot.fif")
    for a in annotations:
        print(a["description"], a["onset"], a["duration"])

if Path("part-01-epo.fif").is_file():
    epochs = mne.read_epochs("part-01-epo.fif", preload=False)
    fs = epochs.info["sfreq"]
    print(fs, epochs.ch_names, epochs.event_id)
    for label in epochs.event_id:
        data = epochs[label].get_data()  # 窗口 × 通道 × 采样点，EEG 默认单位为 V
        print(label, data.shape, data.shape[0] * data.shape[2] / fs, "秒")
```

例如 `music_regulation` 输出 `(29, 64, 4096)`，采样率为 2048 Hz，代表 58 秒音乐窗。注释可以长于 58 秒。若要定位第一个音乐窗，先在 `epochs.tsv` 筛选该卷和该阶段，取对应的 `epoch_index`。它指向未按阶段筛选的原始 `epochs`，不能直接当作 `epochs["music_regulation"]` 内的序号。

项目为分窗单独定义了[类别编号](../tools/eeg/segment.py)。`induction` 为 1，`music_regulation` 为 2，`video_regulation` 为 3，`natural_recovery` 为 4。编号 2 在分窗里表示音乐，在原始 Trigger 表里表示焦虑诱发开始。按阶段名称选窗，按 `target_emotion` 查目标情绪。其他范式的 `baseline_rest` 和 `post_rest` 分别为 5 和 6。

### 窗口的含义和限制

- [核对程序](../tools/eeg/audit.py)检查运行编号、卷次、采样率及各段起止与事件编号。通过 [MNE find_events](https://mne.tools/stable/generated/mne.find_events.html) 的 `output="step"` 复查每个脉冲的开始和回零，逐项核对原始样本、码值与脉宽。项目只用低 8 位 `0xFF`，输入 9–16 的同步或按键信号需另解码。已跳过跨卷区间、混合采样率或核对失败的输入需先人工复核。各卷独立输出，从本卷采样点 0 开始计数。
- 阶段从开始码起算。每段独立切不重叠的完整窗，默认 2 秒，窗长必须恰好对应整数采样点。[MNE Epochs](https://mne.tools/stable/generated/mne.Epochs.html) 包含末端样本，故 N 点窗使用 `tmax=(N-1)/fs`。尾部不补齐、不拼接，完整持续标签仍在注释中。多素材若有片尾等待，工具提示并保留实测区间，`held_ms` 是整段的记录。
- 分窗只纳入诱发、音乐调控、视频调控、自然恢复、试前和试后静息。量表与提示只保留注释。FIF 的 `event_id` 是分析类别编号，按名称选取，如 `epochs["music_regulation"]`。原始 Trigger 码见 `bdf_events.tsv`。不要把相邻窗当成独立被试或独立评分。
- 默认排除 Status 和常见辅助通道（含 EXG）。自定义通道命名或 EXG 用作参考时，应先核对通道表，必要时在原 BDF 上重做参考和预处理。此工具保留 MNE 对已有坏段注释的剔除，不自动按试次质量筛选、滤波、重参考或去伪迹。输出包含脑电和标识信息，请按原始数据的权限管理。
- 在仓库根目录运行 `uv run --no-project --with mne==1.13.2 python -m unittest discover -s tools/eeg/tests` 可复验合成 BDF、真实格式导出表和 FIF 回读。

## 正式采集前最值得补验的两件事

1. **相邻脉冲能否分开。** [发送线程](../src-tauri/src/experiment/worker.rs)设置约 12 ms 最小写入间隔，默认 8 ms 脉宽只剩约 4 ms 名义低电平。实测 10→70、73→61 和连续换段，在目标保存采样率检查每对码之间至少有一个低 8 位全零样本。尤其注意 [ActiView 从 2048 降至 256 Hz 时按位合并触发](https://www.biosemi.nl/forum/viewtopic.php?t=1456)。建议先以原采样率保存，回读后再降采样。
2. **起止码与真实声画相差多少。** 视频用[首帧回调或后备事件](../src/ui/videoFrameOnset.ts)，音乐用播放器的 playing 事件。按 [BioSemi 官方时序与隔离说明](https://www.biosemi.com/faq/trigger_signals.htm)用光电传感器和麦克风在同一采集时钟记录可辨识的测试闪光与音响。分别重复测开始和结束，统计实际呈现时间减去触发时间的中位数、波动、最大绝对偏差和漏检数。长片再检查中间同步点与末端漂移。按分析目标事先约定可接受误差。项目日志间隔差的 1 秒检查只用于排查错配。

现有[自然恢复样例](formal-session-protocol.md#42-触发码时间线)只验证该轮的码值与顺序。正式使用前，音乐、视频各做一轮单素材和一轮连续换段，保留 BDF、日志、切段表及声画测量结果。
