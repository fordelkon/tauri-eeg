import RecordingPathControl from './RecordingPathControl';
import guide from './ExperimentPreparation.module.css';
import styles from './ExperimentSettings.module.css';

type Props = {
  formal: boolean;
  locked: boolean;
  path: string;
  onCopy: () => void;
  confirmed: boolean;
  onConfirmation: (checked: boolean) => void;
};

export default function PreparationRecording({
  formal,
  locked,
  path,
  onCopy,
  confirmed,
  onConfirmation,
}: Props) {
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
      <p className={guide.introduction}>
        在 ActiView 使用此路径开始保存。确认绿色 Saving，且 Total Saved [sec] 持续增加。
      </p>
      <label className={`${styles.check} ${guide.recordingCheck}`}>
        <input
          type="checkbox"
          disabled={locked || !path}
          checked={confirmed}
          onChange={(event) => onConfirmation(event.target.checked)}
        />
        我已在 ActiView 启动本次 BDF 保存
      </label>
      <p className={styles.muted}>更换被试或实验配置后，请使用新路径并重新确认保存。</p>
    </>
  );
}
