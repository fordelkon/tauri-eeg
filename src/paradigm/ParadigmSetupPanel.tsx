import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { getTriggerStatus } from '../experiment/api';
import { readExperimentPreferences } from '../experiment/settings';
import { isRegulationWindowOpenInStorage } from '../pages/home/effectEvaluationFlow';
import ParadigmVideoPreview from './ParadigmVideoPreview';
import { BASELINE_REST_MS, POST_VIDEO_REST_MS, STARTING_HINT_MS } from './paradigmTimeline';
import { useParadigmVideoLibrary } from './useParadigmVideoLibrary';
import { ParadigmLibraryList } from './ParadigmLibraryList';
import { readStoredSubjectId, writeStoredSubjectId } from '../storage/currentSubject';
import {
  PARADIGM_BLOCKS_BY_KIND,
  PARADIGM_EMOTION_DISPLAY_ORDER,
  PARADIGM_TRIALS_PER_CLASS,
  paradigmEmotionLabels,
} from './types';
import {
  defaultSessionRunId,
  libraryClassKeys,
  sessionKindDescriptions,
  sessionKindShortLabels,
  sessionKinds,
} from './paradigmSessionKinds';
import type {
  ParadigmEmotion,
  ParadigmSessionKind,
  ParadigmTrialPlanItem,
  ParadigmVideoEntry,
} from './types';
import styles from './ParadigmSession.module.css';
import panels from './ParadigmPanels.module.css';

export const PARADIGM_MIN_VIDEOS_PER_CLASS = 5;

/** localStorage write latency budget for the subject-id memory. */
const SUBJECT_ID_PERSIST_DEBOUNCE_MS = 300;

export type ParadigmStartRequest = {
  sessionKind: ParadigmSessionKind;
  subjectId: string;
  sessionRunId: string;
  queue: ParadigmTrialPlanItem[];
  /** Rehearsal records events and ratings without hardware output. */
  dryRun: boolean;
};

export type StartedParadigmRequest = ParadigmStartRequest & { runId: string };

type Props = {
  preparedKind?: ParadigmSessionKind;
  preparedSubjectId?: string;
  onStartSession: (request: ParadigmStartRequest) => void;
  startPending: boolean;
  startError: string | null;
};

export default function ParadigmSetupPanel({
  onStartSession,
  startPending,
  startError,
  preparedKind,
  preparedSubjectId,
}: Props) {
  const [triggerConnected, setTriggerConnected] = useState(false);
  const [triggerTested, setTriggerTested] = useState(false);
  const preferences = readExperimentPreferences();
  useEffect(() => {
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void getTriggerStatus()
        .then((status) => {
          if (generation === request) {
            setTriggerConnected(status.connected);
            setTriggerTested(status.tested);
          }
        })
        .catch(() => {
          if (generation === request) {
            setTriggerConnected(false);
            setTriggerTested(false);
          }
        });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      generation += 1;
      window.removeEventListener('focus', refresh);
    };
  }, []);
  const [sessionKind, setSessionKind] = useState<ParadigmSessionKind>(
    preparedKind ?? 'personal_calibration',
  );
  const [subjectId, setSubjectId] = useState(() => preparedSubjectId ?? readStoredSubjectId());
  const [sessionRunId, setSessionRunId] = useState(() => defaultSessionRunId(new Date()));
  // Inline field errors stay hidden until blur.
  const [touchedFields, setTouchedFields] = useState({
    sessionRunId: false,
    subjectId: false,
  });
  // Session-only by design: a sticky dry-run flag would silently skip data
  // collection on a real run, so it resets on every app launch.
  const [rehearsalSelected, setDryRun] = useState(() => preferences.mode === 'rehearsal');
  const dryRun = __EXPERIMENT_DEV__ && rehearsalSelected;
  const [conflict, setConflict] = useState<string | null>(null);
  const sessionKindGroupRef = useRef<HTMLDivElement>(null);
  // Video-library state (load/restore, silent queue preview, preview modal)
  // lives in its own hook; only the start gate stays on the panel.
  const {
    chooseLibraryRoot,
    library,
    libraryError,
    loadingLibrary,
    previewVideo,
    queueError,
    queuePreview,
    retryQueue,
    setPreviewVideo,
  } = useParadigmVideoLibrary({ sessionKind, sessionRunId });

  // Debounced subject-id persistence: localStorage.setItem per keystroke
  // stalls fast typing, so the write waits for a pause and is flushed on
  // unmount so navigating away cannot lose the last typed value.
  const subjectIdPersistTimerRef = useRef<number | null>(null);
  const pendingSubjectIdRef = useRef<string | null>(null);

  const activeBlocks = PARADIGM_BLOCKS_BY_KIND[sessionKind];
  const scheduleText = activeBlocks
    .map((emotion) => `${paradigmEmotionLabels[emotion]} × ${PARADIGM_TRIALS_PER_CLASS}`)
    .join(' → ');

  // WAI-ARIA radio pattern: ArrowLeft/ArrowRight move to (and select) the
  // neighbouring pill with wrap-around; focus follows the selection. The
  // buttons carry roving tabindex so Tab enters and leaves the group once.
  const handleSessionKindKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
        return;
      }

      event.preventDefault();
      const offset = event.key === 'ArrowRight' ? 1 : -1;
      const currentIndex = sessionKinds.indexOf(sessionKind);
      const nextKind =
        sessionKinds[(currentIndex + offset + sessionKinds.length) % sessionKinds.length];

      setSessionKind(nextKind);
      sessionKindGroupRef.current
        ?.querySelector<HTMLButtonElement>(`[data-session-kind="${nextKind}"]`)
        ?.focus();
    },
    [sessionKind],
  );

  // "Connected" alone is not proof the port can carry triggers — a Bluetooth
  // virtual port opens just as happily and fails every write — so a passed
  // test pulse (254) since the last connect is part of device readiness.
  const subjectIdTrimmed = subjectId.trim();
  const sessionRunIdTrimmed = sessionRunId.trim();
  function getBlocker() {
    if (!subjectIdTrimmed) return '请填写被试 ID。';
    if (!sessionRunIdTrimmed) return '请填写本次唯一的会话运行 ID。';
    if (loadingLibrary) return '正在读取素材库…';
    if (!library?.valid) return '请选择有效的视频根目录。';
    if (queueError) return '请重新生成试次队列。';
    if (!queuePreview) return '正在生成试次队列…';
    if (!dryRun) {
      if (!triggerConnected) return '请返回实验设置连接触发盒。';
      if (!triggerTested) return '请返回实验设置发送测试 Trigger（254）。';
      if (!preferences.externalRecordingConfirmed) {
        return '请返回实验设置，准备新的 BDF 并确认 ActiView 正在保存。';
      }
    }
    return null;
  }
  const blocker = getBlocker();
  const canStartSession = !blocker && !startPending && !previewVideo;

  // Stable handler handed to the memoized ParadigmLibraryList so the list
  // never re-renders because of a new preview-opening closure.
  const handlePreviewSelect = useCallback(
    (emotion: ParadigmEmotion, entry: ParadigmVideoEntry) => {
      setPreviewVideo({ emotion, entry });
    },
    [setPreviewVideo],
  );

  const updateSubjectId = useCallback((value: string) => {
    // React state stays immediate; only the localStorage write is debounced.
    setSubjectId(value);
    pendingSubjectIdRef.current = value;
    if (subjectIdPersistTimerRef.current !== null) {
      window.clearTimeout(subjectIdPersistTimerRef.current);
    }
    subjectIdPersistTimerRef.current = window.setTimeout(() => {
      subjectIdPersistTimerRef.current = null;
      const pending = pendingSubjectIdRef.current;
      pendingSubjectIdRef.current = null;
      if (pending !== null) {
        writeStoredSubjectId(pending);
      }
    }, SUBJECT_ID_PERSIST_DEBOUNCE_MS);
  }, []);

  // Flush the pending debounced subject-id write when the panel unmounts
  // (navigation, session start) so the last typed value is never lost.
  useEffect(() => {
    return () => {
      if (subjectIdPersistTimerRef.current !== null) {
        window.clearTimeout(subjectIdPersistTimerRef.current);
        subjectIdPersistTimerRef.current = null;
      }
      const pending = pendingSubjectIdRef.current;
      pendingSubjectIdRef.current = null;
      if (pending !== null) {
        writeStoredSubjectId(pending);
      }
    };
  }, []);

  const markFieldTouched = useCallback((field: keyof typeof touchedFields) => {
    setTouchedFields((current) => (current[field] ? current : { ...current, [field]: true }));
  }, []);

  function startSession() {
    if (!queuePreview || !canStartSession) {
      return;
    }

    // Reverse half of the paradigm/effect-evaluation mutual exclusion
    // (R4/F4): a live regulation window owns the operator's attention and
    // possibly the EEG recording, mirroring the wizard's own paradigm check.
    if (isRegulationWindowOpenInStorage(window.sessionStorage)) {
      setConflict('效果评价调控进行中，请先回到「效果评价」结束本次调控，再开始实验范式。');
      return;
    }

    setConflict(null);
    onStartSession({
      sessionKind,
      subjectId: subjectIdTrimmed,
      sessionRunId: sessionRunIdTrimmed,
      queue: queuePreview.queue,
      dryRun,
    });
  }

  return (
    <div className={`${styles.panel} ${panels.panel}`} aria-label="实验范式设置">
      <fieldset
        className={panels.panelSection}
        disabled={startPending || !!previewVideo}
        aria-label="实验信息"
      >
        <div className={panels.planHeader}>
          <h2 className={styles.sectionTitle}>
            {preparedKind ? sessionKindShortLabels[preparedKind] : '实验信息'}
          </h2>
          <span>
            {scheduleText} · 共 {activeBlocks.length * PARADIGM_TRIALS_PER_CLASS} 个试次
          </span>
        </div>
        <p className={styles.sectionHint}>
          每个试次先静息 {BASELINE_REST_MS / 1000} 秒，提示 {STARTING_HINT_MS / 1000}{' '}
          秒，观看视频后静息 {POST_VIDEO_REST_MS / 1000} 秒，再填写 SAM。
          {activeBlocks.length > 1 && '阶段间休息，由主试确认继续。'}
        </p>

        <div className={styles.fieldGrid}>
          <label className={styles.fieldLabel}>
            <span>被试 ID</span>
            <input
              className={styles.textInput}
              readOnly={preparedSubjectId !== undefined}
              value={subjectId}
              onChange={(event) => updateSubjectId(event.currentTarget.value)}
              onBlur={() => markFieldTouched('subjectId')}
              placeholder="例如 subj-001"
              autoComplete="off"
            />
            {touchedFields.subjectId && subjectIdTrimmed.length === 0 ? (
              <span className={styles.fieldError}>请填写被试 ID</span>
            ) : null}
          </label>
          <label className={styles.fieldLabel}>
            <span>会话运行 ID</span>
            <input
              className={styles.textInput}
              value={sessionRunId}
              onChange={(event) => setSessionRunId(event.currentTarget.value)}
              onBlur={() => markFieldTouched('sessionRunId')}
              placeholder="例如 run-20260823-1945"
              autoComplete="off"
            />
            {touchedFields.sessionRunId && sessionRunIdTrimmed.length === 0 ? (
              <span className={styles.fieldError}>请填写本次唯一的会话运行 ID</span>
            ) : null}
          </label>
        </div>

        {!preparedKind && (
          <div
            ref={sessionKindGroupRef}
            className={styles.pillRadioRow}
            role="radiogroup"
            aria-label="实验类型"
            onKeyDown={handleSessionKindKeyDown}
          >
            <span className={styles.pillRadioLabel}>实验类型:</span>
            {sessionKinds.map((kind) => {
              const isSelected = sessionKind === kind;

              return (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  data-session-kind={kind}
                  aria-checked={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  title={sessionKindDescriptions[kind]}
                  className={`${styles.pillRadio} ${isSelected ? styles.selectedPillRadio : ''}`}
                  onClick={() => setSessionKind(kind)}
                >
                  {sessionKindShortLabels[kind]}
                </button>
              );
            })}
          </div>
        )}

        <h3 className={styles.subSectionRow}>视频素材</h3>

        <div className={styles.actionRow}>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={loadingLibrary}
            onClick={() => void chooseLibraryRoot()}
          >
            {loadingLibrary ? '读取中…' : '选择视频根目录'}
          </button>
          {library ? <code>{library.rootPath}</code> : <span>未选择目录</span>}
        </div>

        {library ? (
          <div className={styles.librarySummary}>
            {PARADIGM_EMOTION_DISPLAY_ORDER.map((emotion) => {
              const count = library[libraryClassKeys[emotion]].length;
              const isUnused = !activeBlocks.includes(emotion);

              return (
                <span
                  key={emotion}
                  className={`${styles.classChip} ${count < PARADIGM_MIN_VIDEOS_PER_CLASS ? styles.isShort : ''} ${isUnused ? styles.isUnused : ''}`}
                  title={isUnused ? '当前实验类型不采集该类别' : undefined}
                >
                  {paradigmEmotionLabels[emotion]} {count} 个
                </span>
              );
            })}
          </div>
        ) : null}

        {library && library.problems.length > 0 ? (
          <ul className={styles.problemList} role="alert">
            {library.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}

        {library && library.readinessWarnings.length > 0 ? (
          <details className={styles.warningBanner}>
            <summary>素材数量提醒 · {library.readinessWarnings.length} 项，不影响本次启动</summary>
            {library.readinessWarnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </details>
        ) : null}

        {library ? (
          <ParadigmLibraryList
            library={library}
            positions={queuePreview?.positions}
            onSelectPreview={handlePreviewSelect}
          />
        ) : null}

        {libraryError && (
          <div role="alert" className={styles.errorBanner}>
            {libraryError}
          </div>
        )}
        {queueError && (
          <div className={`${styles.actionRow} ${styles.warningBanner}`}>
            <span role="alert">{queueError}</span>
            <button
              type="button"
              className={`${styles.secondaryButton} ${styles.miniButton}`}
              onClick={retryQueue}
            >
              重新生成队列
            </button>
          </div>
        )}

        <h3 className={styles.subSectionRow}>开始前核对</h3>

        <div className={styles.readinessRow}>
          {__EXPERIMENT_DEV__ && !preparedKind ? (
            <button
              type="button"
              role="switch"
              aria-checked={dryRun}
              title="切换排练模式。排练不发送硬件 Trigger，仍保存实验事件与 SAM"
              className={`${styles.pillRadio} ${dryRun ? styles.selectedPillRadio : ''}`}
              onClick={() => setDryRun((value) => !value)}
            >
              {dryRun ? '排练 · 不发送 Trigger' : '正式 · 发送 Trigger'}
            </button>
          ) : (
            <strong>{dryRun ? '排练 · 不发送 Trigger' : '正式 · 发送 Trigger'}</strong>
          )}
          {!dryRun && (
            <span
              className={`${styles.deviceLight} ${styles.miniLight} ${triggerConnected && triggerTested ? styles.connectedLight : ''}`}
            >
              <span
                className={`${styles.deviceLightDot} ${styles.miniLightDot} ${triggerConnected && triggerTested ? styles.connectedLightDot : ''}`}
                aria-hidden="true"
              />
              Trigger{' '}
              {triggerConnected
                ? triggerTested
                  ? '已连接 · 测试通过'
                  : '已连接 · 未测试'
                : '未连接'}
            </span>
          )}
          {!dryRun && (
            <span>
              {preferences.externalRecordingConfirmed ? '已确认 BDF 保存' : '待确认 BDF 保存'}
            </span>
          )}

          <button
            type="button"
            className={`${styles.primaryButton} ${panels.start}`}
            disabled={!canStartSession}
            onClick={startSession}
          >
            {startPending ? '启动中…' : '开始实验'}
          </button>
        </div>

        {blocker && (
          <p role="status" className={styles.sectionHint}>
            {blocker}
          </p>
        )}
        <p className={styles.sectionHint}>
          组内连续随机播放，修改会话运行 ID 会重新编排试次。 视频与静息阶段按 Esc 可申请结束实验。
          {dryRun && '排练时可按 Ctrl + Shift + S 跳过当前试次，跳过会记入日志。'}
        </p>

        {(conflict || startError) && (
          <div role="alert" className={styles.errorBanner}>
            {conflict || startError}
          </div>
        )}
      </fieldset>

      {previewVideo ? (
        <ParadigmVideoPreview entry={previewVideo.entry} onClose={() => setPreviewVideo(null)} />
      ) : null}
    </div>
  );
}
