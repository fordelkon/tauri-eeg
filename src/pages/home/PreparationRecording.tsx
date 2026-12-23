import { useEffect, useState } from 'react';
import { inspectReservedBdf } from '../../experiment/api';
import { describeRecordingProbe, type ProbeMessage } from '../../experiment/recordingProbe';
import RecordingPathControl from './RecordingPathControl';
import guide from './ExperimentPreparation.module.css';
import styles from './ExperimentSettings.module.css';

type Props = {
  formal: boolean;
  locked: boolean;
  path: string;
  userId: string;
  subjectId: string;
  remoteRecording: boolean;
  onRemoteChange: (remote: boolean) => void;
  onCopy: () => void;
  confirmed: boolean;
  onConfirmation: (checked: boolean) => void;
};

export default function PreparationRecording(props: Props) {
  const { formal, locked, path, onCopy, userId, subjectId } = props;
  if (!formal)
    return (
      <>
        <p className={guide.introduction}>排练不要求 ActiView 保存，可以继续核对实验。</p>
        <p className={styles.muted}>
          若想验证硬件入标，先在 ActiView 保存短 BDF，再回到“连接与测试”发送 254。
        </p>
      </>
    );
  return (
    <>
      <RecordingPathControl path={path} disabled={locked} onCopy={onCopy} />
      {path && (
        <label className={styles.check}>
          <input
            type="checkbox"
            disabled={locked}
            checked={props.remoteRecording}
            onChange={(event) => props.onRemoteChange(event.target.checked)}
          />
          在另一台电脑保存 BDF
        </label>
      )}
      {path && props.remoteRecording && (
        <p className={styles.environmentNotice}>
          双机采集请在采集电脑使用相同文件名保存。停止保存后将本轮各卷复制到本机，归档时点「选择 BDF
          文件」。
        </p>
      )}
      <RecordingConfirmation
        key={JSON.stringify([userId, subjectId, path, props.remoteRecording])}
        {...props}
      />
      <p className={styles.muted}>更换被试或实验配置后，请使用新路径并重新确认保存。</p>
    </>
  );
}

function RecordingConfirmation({
  path,
  userId,
  subjectId,
  remoteRecording,
  confirmed,
  locked,
  onConfirmation,
}: Props) {
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState<ProbeMessage>();
  const checking = !confirmed && !!path && !message;
  useEffect(() => {
    if (!path || locked || confirmed) return;
    let current = true;
    let request = 0;
    const check = () => {
      if (!current) return;
      const id = ++request;
      setMessage(undefined);
      void inspectReservedBdf(userId, subjectId, path)
        .catch(() => null)
        .then((probe) => {
          if (current && id === request) setMessage(describeRecordingProbe(probe, remoteRecording));
        });
    };
    queueMicrotask(check);
    // Returning from ActiView is the natural point to refresh the snapshot.
    window.addEventListener('focus', check);
    return () => {
      current = false;
      window.removeEventListener('focus', check);
    };
  }, [attempt, confirmed, locked, path, subjectId, userId, remoteRecording]);
  return (
    <>
      <p className={guide.introduction}>
        在 ActiView 核对通道和采样率，确认绿色 Saving，且 Total Saved [sec] 持续增加。
      </p>
      {path && (
        <>
          <button
            type="button"
            className={styles.ghostButton}
            disabled={locked || checking}
            onClick={() => {
              if (confirmed) onConfirmation(false);
              else setAttempt((value) => value + 1);
            }}
          >
            {checking ? '正在检查…' : confirmed ? '重新检查并撤回确认' : '检查文件写入'}
          </button>
          {!checking && message && (
            <p
              role={message.blocked ? 'alert' : 'status'}
              className={message.blocked ? styles.errorMessage : styles.environmentNotice}
            >
              {message.text}
            </p>
          )}
        </>
      )}
      <label className={`${styles.check} ${guide.recordingCheck}`}>
        <input
          type="checkbox"
          disabled={locked || !path || checking || (!confirmed && message?.blocked)}
          checked={confirmed}
          onChange={(event) => onConfirmation(event.target.checked)}
        />
        我已在 ActiView 启动本次 BDF 保存
      </label>
    </>
  );
}
