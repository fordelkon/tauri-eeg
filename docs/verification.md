# 实验验收

按改动要证明的事实选证据。涉及多层时分别记录结果和缺口。

| 要证明什么 | 完成证据 |
|---|---|
| 发行版只提供正式采集 | 对 `pnpm tauri build` 产物检查两个实验入口，核对已有排练偏好不能启用排练。未确认正式录制时无法开始，未完成的量表不能通过，刺激期间的排练快捷键无效。实验仍可中止。 |
| 开发版排练中的操作和反馈一致 | 从实际桌面入口复现。记录模式、操作前后的步骤、控件状态及可见回复。自动化可补查不同宽度、缩放和输入法。 |
| 实验状态机或日志正确 | 用可重复的时钟、媒体事件或 IPC 测试核对阶段、事件顺序及重复或中断后的结果。模块边界见[执行所有权](architecture-execution.md)。 |
| 流程标记到达设备 | 按[BioSemi 操作](biosemi-operation.md)和[触发码规范](biosemi-trigger-implementation.md)核对正式运行。排练不发送流程标记；显式发送测试码 254 是单独的设备测试。 |
| 标记确实写入某次采集 | 记录对应 run，回读 ActiView 保存的 BDF Status，与应用日志的码值、顺序和数量逐一对应。界面显示已连接、模拟 IPC 成功和另一种范式的历史结果都不能替代本次 BDF。 |

按问题查阅[正式实验流程](formal-session-protocol.md)、[三时点情绪自评](momentary-assessment.md)、[逐试次 SAM](scale-instruments.md)或[视频素材要求](video-library-requirements.md)。涉及真实采集时，使用已获授权的设备与测试数据。

通过开发服务运行 `node tests/effect-media-ui-smoke.cjs`、`node tests/paradigm-ui-smoke.cjs` 与 `node tests/experiment-archive-ui-smoke.cjs`，分别用 `EFFECT_MEDIA_URL`、`PARADIGM_SMOKE_URL`、`ARCHIVE_UI_URL` 指向服务。它们测试模拟 IPC 下的多种条件、试次和归档。设置 `STIMULUS_URL` 和 `STIMULUS_WAIT_FULL=1` 运行 `node tests/stimulus-presentation-smoke.cjs` 可检查整分钟静息。

运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib experiment::bdf_tests` 检查合成文件、错配与分卷。另可下载 [BioSemi 公开测试文件](https://www.biosemi.com/download/BDFtestfiles.zip)，将 `BDF_TEST_DIR` 指向含两个 BDF 的解压目录，运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib experiment::bdf_tests::vendor_samples -- --ignored`。厂商文件只验证读数，正式运行仍须用本次 BDF 与日志检查。

复验已有正式运行时，可将 `BDF_RUN_MANIFEST` 指向授权的 `manifest.json`，`BDF_AUDIT_OUT` 指向尚不存在的新目录。运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib experiment::bdf_tests::local_run_audit -- --ignored`，只读核对该清单关联的 BDF。确认报告匹配且没有跳过跨卷区间，再按 [MNE 切段说明](biosemi-mne-segmentation.md#从导出文件到-mne)复核各卷、通道、完整窗和尾段。测试清单和导出文件包含实验数据，保留在仓库外。

### 一键核验并归档

1. 用 `cargo test --manifest-path src-tauri/Cargo.toml --lib` 检查五种任务的路径预留与版本、账号归属、异常标记、跨卷区间和分析失败后的留存。
2. 在[本机分析环境](biosemi-operation.md#本机分析环境)准备好后运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib experiment::archive_tests::embedded_mne_writes_real_epochs_from_a_desktop_export -- --ignored`。该测试从合成 BDF 和内存数据库开始，调用实际内嵌脚本，检查注释、窗口、索引与统计。
3. 复验已授权的数据时，将环境变量 `BDF_CHECK_EXPORT` 指向含核对报告和两张 BDF 表的目录，运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib experiment::mne::tests::replay_local_export -- --ignored --nocapture`。测试只复制三份核对文件到临时目录，读取报告中指定的原始 BDF，核对窗口总数后清理临时目录。
4. `tests/experiment-archive-ui-smoke.cjs` 使用模拟 IPC，覆盖结果页一键归档、历史记录、排序、重复点击保护、标记不符与环境失败。桌面端另用已停止保存的测试记录，核对页面回执、实际目录和每个窗口的原始位置。重复归档应产生新版本，手动导出不启动 MNE。

### 多素材准备与播放

为核对发布页面，可在构建后执行 `pnpm exec vite preview --port 1421`，并在另一终端运行 `node tests/biosemi-ui-smoke.cjs --release`。脚本使用 Edge 和模拟设备，检查旧排练偏好、正式录制前置条件及首次单题自评。用 `cargo test --manifest-path src-tauri/Cargo.toml --lib --features tauri/custom-protocol` 核对发布协议的后端限制。

多素材准备使用 `node tests/effect-sequence-preparation-smoke.cjs`，以 `SEQUENCE_PREP_URL` 指向开发服务。该脚本模拟媒体元数据，覆盖素材不足、排程、重验、确认失效和跨轮准备。

多素材播放使用 `node tests/effect-sequence-ui-smoke.cjs`，可用 `EFFECT_SEQUENCE_URL` 指向开发服务。该脚本需要本地视频库和 Edge，使用测试 WAV 和模拟 IPC。加 `--formal` 验证正式禁跳、真实条件时长、逐段起止、跨轮 BDF 确认和系列导出请求。正式模式测试默认在诱发视频观察到首帧后跳至片尾，另加 `--full-first-induction` 可完整播放首轮两段诱发视频。用 `EFFECT_METHOD=video` 或 `music` 可单独验证一种调控条件。验证生产前端时，令 `EFFECT_SEQUENCE_URL` 指向预览服务、`EFFECT_VIDEO_ORIGIN` 指向提供测试 MP4 的本机开发服务，使用 `--formal`。以上均不能证明真实设备记录或物理刺激时序。
