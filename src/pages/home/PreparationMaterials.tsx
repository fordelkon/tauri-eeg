import { open } from '@tauri-apps/plugin-dialog';
import { loadParadigmVideoLibrary } from '../../paradigm/paradigmApi';
import { writeStoredLibraryRootPath } from '../../paradigm/paradigmStorage';
import styles from './ExperimentSettings.module.css';
import guide from './ExperimentPreparation.module.css';
import type { ExperimentDestination } from '../../experiment/preparation';
import type { ParadigmVideoLibrary } from '../../paradigm/types';
import type { EffectRegulationMethod } from './effectEvaluationFlow';
type Props = {
  locked: boolean;
  desktop: boolean;
  library: string;
  setLibrary: (s: string) => void;
  librarySummary: string;
  setLibrarySummary: (s: string) => void;
  setValidatedLibrary: (library: ParadigmVideoLibrary | null) => void;
  sequence: boolean;
  destination: ExperimentDestination;
  method: EffectRegulationMethod | null;
  perform: (key: string, context: string, action: () => Promise<void>) => Promise<void>;
  busyClass: (key: string) => string;
};
export default function PreparationMaterials({
  locked,
  desktop,
  library,
  setLibrary,
  librarySummary,
  setLibrarySummary,
  setValidatedLibrary,
  sequence,
  destination,
  method,
  perform,
  busyClass,
}: Props) {
  const music = destination === 'effect' && method === 'music';
  return (
    <>
      <p className={guide.introduction}>
        {destination === 'paradigm'
          ? '请选择范式视频素材库。'
          : music
            ? '本轮先观看诱发视频，评分后进入音乐调控。请选择诱发视频所在的素材库。'
            : method === 'video'
              ? '请选择包含诱发视频和调控视频的素材库。'
              : '请选择诱发视频所在的素材库。'}
        已保存的素材库会自动检查。
      </p>
      <label>
        素材库根目录
        <input
          disabled={locked}
          value={library}
          onChange={(event) => {
            setLibrary(event.target.value);
            setValidatedLibrary(null);
            setLibrarySummary('');
          }}
        />
      </label>
      <div className={styles.row}>
        <button
          type="button"
          disabled={locked || !desktop}
          className={`${styles.ghostButton} ${busyClass('pickFolder')}`}
          onClick={() =>
            void perform('pickFolder', '选择素材库目录', async () => {
              const chosen = await open({
                directory: true,
                multiple: false,
                title: '选择范式素材库',
              });
              if (typeof chosen === 'string') {
                setLibrary(chosen);
                setValidatedLibrary(null);
                setLibrarySummary('');
              }
            })
          }
        >
          选择文件夹
        </button>
        <button
          type="button"
          disabled={locked || !desktop || !library.trim()}
          className={busyClass('validateLibrary')}
          onClick={() =>
            void perform('validateLibrary', '验证素材库', async () => {
              setValidatedLibrary(null);
              setLibrarySummary('');
              const loaded = await loadParadigmVideoLibrary(library.trim());
              if (!loaded.valid) {
                throw new Error(loaded.problems.join('；') || '素材库未通过验证。');
              }
              writeStoredLibraryRootPath(library.trim());
              setValidatedLibrary(loaded);
              setLibrarySummary(
                `素材库已验证：焦虑 ${loaded.anxiety.length}、抑郁 ${loaded.depression.length}、恐惧 ${loaded.fear.length}、平静 ${loaded.calm.length}。`,
              );
            })
          }
        >
          验证并保存素材库
        </button>
      </div>
      {librarySummary && (
        <p className={styles.muted} role="status">
          {librarySummary}
        </p>
      )}
      {music && !sequence && (
        <p className={styles.muted}>
          评分后可直接生成音乐，也可以选择已有曲目。生成等待时间不计入调控时长。
        </p>
      )}
    </>
  );
}
