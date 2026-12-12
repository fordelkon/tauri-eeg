import { memo, useState } from 'react';
import { PARADIGM_EMOTION_DISPLAY_ORDER, paradigmEmotionLabels } from './types';
import type { ParadigmEmotion, ParadigmVideoEntry, ParadigmVideoLibrary } from './types';
import styles from './ParadigmSession.module.css';
import panels from './ParadigmPanels.module.css';

type ParadigmLibraryListProps = {
  library: ParadigmVideoLibrary;
  positions?: ReadonlyMap<string, number>;
  onSelectPreview: (emotion: ParadigmEmotion, entry: ParadigmVideoEntry) => void;
};

// The closed disclosure never builds the hundreds of preview buttons.
export const ParadigmLibraryList = memo(function ParadigmLibraryList(
  props: ParadigmLibraryListProps,
) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      className={styles.videoListDetails}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className={styles.videoListSummary}>
        素材清单(点击文件名全屏预览)
        {props.positions && (
          <span className={panels.queueSize}>本次入选 {props.positions.size} 段</span>
        )}
      </summary>
      {expanded && <ParadigmLibraryGroups {...props} />}
    </details>
  );
});

export function ParadigmLibraryGroups({
  library,
  positions,
  onSelectPreview,
}: ParadigmLibraryListProps) {
  const [showAll, setShowAll] = useState(!library.valid);
  const queueOnly = !showAll && positions !== undefined;
  return (
    <>
      <div className={styles.actionRow}>
        {(positions || !showAll) && (
          <button
            type="button"
            className={`${styles.secondaryButton} ${styles.miniButton}`}
            onClick={() => setShowAll(!showAll)}
          >
            {!showAll ? '查看全部素材' : '仅看本次入选'}
          </button>
        )}
        <p className={styles.sectionHint}>
          {queueOnly && '按本次播放顺序排列。'}按 Esc 或点击画面关闭预览。
        </p>
      </div>
      {!showAll && !positions ? (
        <p className={styles.sectionHint}>试次队列尚未生成。</p>
      ) : (
        <div className={styles.videoListGrid} aria-label="素材清单">
          {PARADIGM_EMOTION_DISPLAY_ORDER.map((emotion) => {
            const entries = queueOnly
              ? library[emotion]
                  .filter((entry) => positions.has(entry.absolutePath))
                  .sort(
                    (a, b) =>
                      (positions.get(a.absolutePath) ?? 0) - (positions.get(b.absolutePath) ?? 0),
                  )
              : library[emotion];
            if (queueOnly && !entries.length) return null;

            return (
              <div key={emotion} className={styles.videoListGroup}>
                <span className={styles.videoListHeader}>
                  {paradigmEmotionLabels[emotion]}({entries.length})
                </span>
                {entries.length === 0 ? (
                  // Empty class group: a bare "(0)" header otherwise dangles
                  // with no rows beneath it (partial library loads).
                  <span className={styles.videoListEmpty}>该类暂无素材文件</span>
                ) : (
                  entries.map((entry) => {
                    const position = positions?.get(entry.absolutePath);

                    return (
                      <button
                        key={entry.fileName}
                        type="button"
                        className={styles.videoListRow}
                        title={entry.fileName}
                        onClick={() => onSelectPreview(emotion, entry)}
                      >
                        <span className={styles.videoListName}>{entry.fileName}</span>
                        {position && (
                          <span className={styles.selectedVideoBadge}>第 {position} 试次</span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
