import { useCallback, useEffect, useRef, useState } from 'react';
import { preferredTriggerPort } from '../../experiment/triggerPorts';
import { useNavigate } from 'react-router-dom';
import { getTriggerStatus, listTriggerPorts, type TriggerPort } from '../../experiment/api';
import { readExperimentPreferences } from '../../experiment/settings';
import { getPreparationReadiness, type ExperimentDestination } from '../../experiment/preparation';
import { loadParadigmVideoLibrary } from '../../paradigm/paradigmApi';
import { readStoredLibraryRootPath } from '../../paradigm/paradigmStorage';
import { writeStoredSubjectId } from '../../storage/currentSubject';
import { useAuth } from '../../auth/AuthContext';
import { recordingPlanKey, type RecordingPlan } from '../../experiment/recordingPath';
import { effectRecordingPlan, copyRecordingDestination } from './effectRecording';
import type { ParadigmSessionKind, ParadigmVideoLibrary } from '../../paradigm/types';
import PreparationReview from './PreparationReview';
import PreparationNavigation from './PreparationNavigation';
import { SingleMusicPlan } from './SingleMusicPlan';
import PreparationMaterials from './PreparationMaterials';
import { PreparationMusic } from './PreparationMusic';
import PreparationConnection from './PreparationConnection';
import PreparationRecording from './PreparationRecording';
import PreparationSequence from './PreparationSequence';
import { usePreparationSequence } from './usePreparationSequence';
import { isTauriAvailable } from '../../ui/tauriEnvironment';
import { describeFriendlyError } from '../../ui/friendlyError';
import PreparationArchive from './PreparationArchive';
import ParadigmSessionPanel from '../../paradigm/ParadigmSessionPanel';
import { prepareEffectHandoff } from './effectPreparationHandoff';
import { usePreparationDraft } from './usePreparationDraft';
import PreparationPlan from './PreparationPlan';
import styles from './ExperimentSettings.module.css';
import guide from './ExperimentPreparation.module.css';

import { emptyStatus, getPreparationInstructions, steps } from './experimentPreparationSteps';
import { usePublishWorkspaceCommands } from '../../agent/workspaceCommands';
import { getParadigmProgressCommand, getPreparationCommands } from './preparationCommands';
import { useParadigmSessionStatus } from '../../paradigm/paradigmSessionStatus';

export default function ExperimentSettings() {
  const navigate = useNavigate();
  const { currentUser } = useAuth();
  const [paradigmKind, setParadigmKind] = useState<ParadigmSessionKind>('personal_calibration');
  const [stage, setStage] = useState<'settings' | 'paradigm'>('settings');
  const [error, setError] = useState('');
  const {
    effectDraft,
    preferences,
    setPreferences,
    updateEffectDraft,
    savePreferences,
    reviewError,
  } = usePreparationDraft(currentUser, setError);
  const [destination, setDestination] = useState<ExperimentDestination>('effect');
  const continuing = (effectDraft.sequence?.round ?? 1) > 1;
  const [step, setStep] = useState(continuing ? 3 : 0);
  const [status, setStatus] = useState(emptyStatus);
  const [ports, setPorts] = useState<TriggerPort[]>([]);
  const [port, setPort] = useState('');
  const [library, setLibrary] = useState(readStoredLibraryRootPath);
  const [validatedLibrary, setValidatedLibrary] = useState<ParadigmVideoLibrary | null>(null);
  const [librarySummary, setLibrarySummary] = useState('');
  const [notice, setNotice] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const busy = busyKey !== '';
  const desktop = isTauriAvailable();
  const locked = busy || Boolean(status.activeRunId);
  const formal = !__EXPERIMENT_DEV__ || preferences.mode === 'formal';
  const destinationLabel = destination === 'effect' ? '效果评价' : '逐试次范式';
  const sequence = destination === 'effect' && !!effectDraft.options;
  const schedule = usePreparationSequence(
    effectDraft,
    sequence ? validatedLibrary : null,
    currentUser?.id ?? '',
    step > 0,
  );
  const awaitingPlan = sequence && (!schedule.plan || !!reviewError);
  const redraw = () => {
    if (schedule.plan && !updateEffectDraft({})) return;
    schedule.redraw(schedule.plan);
  };
  const plan: RecordingPlan =
    destination === 'effect'
      ? effectRecordingPlan(currentUser?.id ?? '', effectDraft, schedule.plan)
      : {
          userId: currentUser?.id ?? '',
          subjectId: effectDraft.subjectId.trim(),
          kind: paradigmKind,
        };
  const planKey = recordingPlanKey(plan);
  const preparedPath =
    !awaitingPlan && preferences.recordingPlanKey === planKey
      ? preferences.expectedRecordingName
      : '';
  const confirmed = Boolean(preparedPath && preferences.externalRecordingConfirmed);
  const readiness = getPreparationReadiness({
    subjectId: plan.subjectId,
    mode: preferences.mode,
    desktop,
    connected: status.connected,
    triggerTested: status.tested,
    libraryValidated: !!validatedLibrary,
    externalRecordingConfirmed: confirmed,
    activeRunId: status.activeRunId,
  });
  if (awaitingPlan && validatedLibrary) {
    readiness.canEnter = false;
    readiness.steps.review = readiness.steps.materials = 'pending';
    readiness.blockers.push(reviewError || schedule.error || '请等待素材计划检查完成。');
  }
  const pathBlocked = readiness.steps.plan === 'pending' || awaitingPlan;
  const { canEnter } = readiness;
  const current = steps[step];
  const paradigm = useParadigmSessionStatus();
  const initialChecks = useRef({ ports: true, library: true });

  const perform = async (key: string, context: string, action: () => Promise<void>) => {
    if (key === 'refresh' || key === 'connect' || key === 'test')
      initialChecks.current.ports = false;
    if (key === 'validateLibrary') initialChecks.current.library = false;
    setBusyKey(key);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (failure) {
      setError(describeFriendlyError(failure, context));
    } finally {
      setBusyKey('');
    }
  };
  const refresh = useCallback(async (isCurrent: () => boolean = () => true) => {
    const [nextStatus, nextPorts] = await Promise.all([getTriggerStatus(), listTriggerPorts()]);
    if (!isCurrent()) return;
    setStatus(nextStatus);
    setPorts(nextPorts);
    setPort((currentPort) => nextStatus.portName || preferredTriggerPort(nextPorts, currentPort));
  }, []);
  useEffect(() => {
    if (!desktop) return;
    let mounted = true;
    // A discarded StrictMode mount must not start a second device or disk scan.
    queueMicrotask(() => {
      if (!mounted) return;
      const portsCurrent = () => mounted && initialChecks.current.ports;
      const libraryCurrent = () => mounted && initialChecks.current.library;
      void refresh(portsCurrent).catch((failure) => {
        if (portsCurrent()) setError(describeFriendlyError(failure, '读取触发盒状态'));
      });
      const storedLibrary = readStoredLibraryRootPath();
      if (storedLibrary)
        void loadParadigmVideoLibrary(storedLibrary)
          .then((loaded) => {
            if (libraryCurrent()) {
              setValidatedLibrary(loaded.valid ? loaded : null);
              setLibrarySummary(loaded.valid ? '已检查保存的素材库。' : '素材库需要重新验证。');
            }
          })
          .catch(() => {
            if (libraryCurrent()) setLibrarySummary('素材库需要重新验证。');
          });
    });
    return () => {
      mounted = false;
    };
  }, [desktop, refresh]);
  const copyPath = (test: boolean, fresh = false) =>
    perform('recordingPath', '准备保存路径', async () => {
      if (awaitingPlan) throw new Error('请先核对素材计划。');
      setNotice(
        await copyRecordingDestination(
          plan,
          preferences,
          fresh ? '' : preparedPath,
          test,
          savePreferences,
        ),
      );
    });
  const busyClass = (key: string) => (busyKey === key ? styles.isBusy : '');
  const goToStep = (index: number) => {
    setStep(index);
    setNotice('');
    setError('');
  };
  const enterExperiment = () => {
    if (!canEnter || busy) return '请先完成准备并核对当前设置。';
    if (destination === 'effect') {
      if (
        !prepareEffectHandoff({ ...effectDraft, preparedBy: plan.userId, sequence: schedule.plan })
      ) {
        const reason = '未能交接本次配置。请检查当前评价是否已结束，然后重试。';
        setError(reason);
        return reason;
      }
      navigate('/effect-evaluation');
    } else {
      writeStoredSubjectId(plan.subjectId);
      setStage('paradigm');
    }
    return `已进入${destinationLabel}。`;
  };

  usePublishWorkspaceCommands(
    '/experiment-settings',
    stage === 'settings'
      ? getPreparationCommands({
          step,
          goToStep,
          enter: enterExperiment,
          busy,
          formal,
          destinationLabel,
          blockers: readiness.blockers,
        })
      : [getParadigmProgressCommand(paradigm)],
  );

  if (stage === 'paradigm')
    return (
      <section className={styles.workspace} aria-label="实验设置工作区">
        <header className={styles.header}>
          <div>
            <p className={styles.eyebrow}>实验准备完成</p>
            <h1 className={styles.title}>逐试次范式</h1>
          </div>
          <span className={styles.statusPill}>
            {formal ? '准备模式：正式实验' : '准备模式：排练'}
          </span>
        </header>
        <p className={styles.lede}>
          个人校准使用平静视频；独立诱发使用三类情绪视频。音乐或视频调控的前后测请使用效果评价。
        </p>
        {paradigm.phase !== 'finished' && (
          <p className={styles.environmentNotice}>
            {formal ? '正式实验期间，请保持 ActiView 连续保存 BDF。' : '排练将保存操作记录。'}
          </p>
        )}
        <ParadigmSessionPanel preparedSubjectId={plan.subjectId} preparedKind={paradigmKind} />
        <button
          type="button"
          className={`${styles.backButton} ${styles.ghostButton}`}
          disabled={paradigm.active}
          onClick={() => {
            setStage('settings');
            goToStep(4);
            setPreferences(readExperimentPreferences());
            void perform('refresh', '读取触发盒状态', refresh);
          }}
        >
          返回实验设置
        </button>
      </section>
    );

  return (
    <section className={`${styles.workspace} ${guide.workspace}`} aria-label="实验设置工作区">
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>实验准备 / BIOSEMI</p>
          <h1 className={styles.title}>实验设置</h1>
        </div>
        <div className={guide.headerStatus}>
          <span className={formal ? guide.formalMode : guide.rehearsalMode}>
            {plan.hardwareTest
              ? '空载联调 · 发送 Trigger'
              : formal
                ? '正式实验 · 发送 Trigger'
                : '排练 · 不发送流程标记'}
          </span>
          <span className={guide.deviceStatus} data-tested={status.connected && status.tested}>
            {status.connected
              ? `触发盒已连接 · ${status.portName}${status.tested ? ' · 测试通过' : ' · 未测试'}`
              : '触发盒未连接'}
          </span>
        </div>
      </header>
      <p className={styles.lede}>按步骤准备。tauri-eeg 呈现刺激并打标，ActiView 单独保存脑电。</p>
      {!desktop && (
        <p className={styles.environmentNotice} role="status">
          浏览器预览无法访问串口，请在桌面应用中连接设备。
        </p>
      )}
      {status.activeRunId && (
        <p className={styles.environmentNotice} role="status">
          实验进行中，准备设置已锁定。请先完成或结束当前实验。
        </p>
      )}
      <div className={guide.layout}>
        <PreparationNavigation {...{ step, busy, readiness, goToStep }} />
        <div className={guide.content}>
          <section
            className={`${styles.section} ${guide.stepPanel}`}
            aria-labelledby="preparation-title"
          >
            <div className={guide.panelHeader}>
              <div>
                <p className={styles.eyebrow}>第 {step + 1} 步 / 共 5 步</p>
                <h2 id="preparation-title" tabIndex={-1}>
                  {current.title}
                </h2>
              </div>
              <span className={guide.software}>{current.software}</span>
              {step < 4 && (
                <button
                  type="button"
                  disabled={busy}
                  className={guide.compactNext}
                  onClick={() => goToStep(step + 1)}
                >
                  继续：{steps[step + 1].title}
                </button>
              )}
            </div>
            {step === 0 && (
              <PreparationPlan
                account={currentUser?.username ?? ''}
                {...{ destination, paradigmKind, effectDraft, updateEffectDraft }}
                locked={locked || continuing}
                mode={preferences.mode}
                onMode={(mode) => updateEffectDraft({ hardwareTest: false }, mode)}
                onKind={(kind) => {
                  if (updateEffectDraft({})) setParadigmKind(kind);
                }}
                onDestination={(next) => {
                  if (
                    next !== destination &&
                    updateEffectDraft({ hardwareTest: false, musicId: undefined })
                  )
                    setDestination(next);
                }}
              />
            )}
            {step === 1 && (
              <PreparationConnection
                {...{
                  formal,
                  locked,
                  desktop,
                  ports,
                  port,
                  status,
                  setPort,
                  setStatus,
                  refresh,
                  perform,
                  setNotice,
                  busyClass,
                  preparedPath,
                  pathBlocked,
                  copyPath,
                }}
              />
            )}
            {step === 2 && (
              <PreparationMaterials
                {...{
                  locked,
                  desktop,
                  library,
                  setLibrary: (path: string) => {
                    initialChecks.current.library = false;
                    setLibrary(path);
                  },
                  librarySummary,
                  setLibrarySummary,
                  setValidatedLibrary,
                  sequence,
                  destination,
                  method: effectDraft.condition === 'regulation' ? effectDraft.method : null,
                  perform,
                  busyClass,
                }}
              />
            )}
            {step === 2 && !sequence && plan.method === 'music' && (
              <SingleMusicPlan
                userId={plan.userId}
                selected={effectDraft.musicId}
                disabled={locked}
                minutes={effectDraft.durationMinutes}
                onSelect={(musicId) => updateEffectDraft({ musicId })}
              />
            )}
            {step === 2 &&
              sequence &&
              !continuing &&
              effectDraft.options &&
              effectDraft.condition === 'regulation' &&
              effectDraft.method === 'music' && (
                <PreparationMusic
                  options={effectDraft.options}
                  minutes={effectDraft.durationMinutes}
                  disabled={locked || schedule.checking}
                  hasPlan={!!schedule.plan}
                  recheck={redraw}
                />
              )}
            {sequence && (
              <PreparationSequence
                draft={effectDraft}
                {...{ schedule, step, locked, formal, goToStep }}
                onRedraw={redraw}
                onEnd={() => {
                  if (updateEffectDraft({ options: undefined })) goToStep(0);
                }}
              />
            )}
            {step === 3 && (
              <PreparationRecording
                userId={plan.userId}
                subjectId={plan.subjectId}
                remoteRecording={!!preferences.remoteRecording}
                onRemoteChange={(remoteRecording) =>
                  savePreferences({
                    ...preferences,
                    remoteRecording,
                    externalRecordingConfirmed: false,
                  })
                }
                {...{ formal, confirmed }}
                locked={locked || !desktop || pathBlocked}
                path={preparedPath}
                onCopy={() => void copyPath(false)}
                onConfirmation={(externalRecordingConfirmed) =>
                  savePreferences({ ...preferences, externalRecordingConfirmed })
                }
              />
            )}
            {step === 3 && formal && preparedPath && (
              <button
                type="button"
                className={styles.ghostButton}
                disabled={locked || pathBlocked}
                onClick={() => void copyPath(false, true)}
              >
                重新预留并复制新路径
              </button>
            )}
            {step === 4 && (
              <PreparationReview
                {...{
                  destinationLabel,
                  destination,
                  paradigmKind,
                  effectDraft,
                  formal,
                  status,
                  preferences,
                  busy,
                  readiness,
                  goToStep,
                }}
              />
            )}
            {(reviewError || error) && (
              <p className={styles.errorMessage} role="alert">
                {reviewError || error}
              </p>
            )}
            {notice && (
              <p className={styles.resultBanner} role="status">
                {notice}
              </p>
            )}
            <footer className={guide.actions}>
              <button
                type="button"
                className={styles.ghostButton}
                disabled={busy || step === 0}
                onClick={() => goToStep(step - 1)}
              >
                上一步
              </button>
              {step < 4 ? (
                <button type="button" disabled={busy} onClick={() => goToStep(step + 1)}>
                  下一步：{steps[step + 1].title}
                </button>
              ) : (
                <button type="button" disabled={busy || !canEnter} onClick={enterExperiment}>
                  {destination === 'effect' ? '进入效果评价' : '进入逐试次范式'}
                </button>
              )}
            </footer>
          </section>
          <aside className={guide.companion} aria-label="当前操作提示">
            <span className={guide.software}>{current.software}</span>
            <h3>这一步怎么做</h3>
            <ol>
              {getPreparationInstructions(step, formal).map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ol>
            <p>尚未戴帽也可测试保存与打标。正式采集被试脑电前，再检查 CMS、DRL 和电极接触。</p>
          </aside>
        </div>
      </div>
      <PreparationArchive />
    </section>
  );
}
