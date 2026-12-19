import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../auth/AuthContext';
import { useRegisterMusicGenerator } from '../../agent/musicGenerationTarget';
import { generateMusic, getMusicServiceHealth } from '../../music/musicGenerationApi';
import type { GeneratedMusicHistoryItem } from '../../music/musicAssets';
import { buildMusicPrompt } from '../../music/musicPrompt';
import {
  getNextOpenTagSelector,
  setCurrentMusicRegulationTags,
} from '../../music/musicRegulationTags';
import { describeFriendlyError } from '../../ui/friendlyError';
import { isTauriAvailable } from '../../ui/tauriEnvironment';
import { MusicPromptForm } from './MusicPromptForm';
import { TagEditorSheet } from './MusicTagEditor';
import {
  type AgentMusicPromptDetail,
  detailTagColors,
  detailTemplateOptions,
  formatTime,
  generationDurationOptions,
  instrumentOptions,
  instrumentTagColors,
  selectTagValues,
  splitPlannerTags,
  styleOptions,
  styleTagColors,
  toggleTagSelection,
} from './musicRegulationOptions';
import styles from './MusicRegulation.module.css';

type MusicGeneratorProps = {
  embedded?: boolean;
  minimumSeconds?: number;
  disabled?: boolean;
  onGeneratingChange?: (busy: boolean) => void;
  onGenerated: (item: GeneratedMusicHistoryItem) => void;
};

/** Only the caller owns playback. An experiment must explicitly start its timed track. */
export function MusicGenerator({
  embedded = false,
  minimumSeconds = 0,
  disabled = false,
  onGenerated,
  onGeneratingChange,
}: MusicGeneratorProps) {
  const { currentUser } = useAuth();
  // Marks the awaited generateMusic call as abandoned so a late resolution or
  // rejection after 「取消等待」 cannot clobber post-cancel state (or autoplay
  // over whatever the user did next). One token per run also keeps a cancelled
  // wait from interfering with a follow-up generation.
  const generationWaitRef = useRef<{ abandoned: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [openTagSelectorId, setOpenTagSelectorId] = useState<string | null>(null);
  const [generationDevice, setGenerationDevice] = useState<string | null>(null);
  const [generationDuration, setGenerationDuration] = useState<number>(
    () => generationDurationOptions.find((value) => value >= Math.max(30, minimumSeconds)) ?? 120,
  );
  const [instruments, setInstruments] = useState<string[]>([]);
  const [customInstrument, setCustomInstrument] = useState('');
  const [selectedStyles, setSelectedStyles] = useState<string[]>([]);
  const [customStyle, setCustomStyle] = useState('');
  const [detailTemplates, setDetailTemplates] = useState<string[]>([]);
  const [details, setDetails] = useState('');
  const [generationNotice, setGenerationNotice] = useState<string | null>(null);
  const generatedPrompt = useMemo(
    () =>
      buildMusicPrompt(
        instruments,
        customInstrument,
        selectedStyles,
        customStyle,
        detailTemplates,
        details,
      ),
    [customInstrument, customStyle, detailTemplates, details, instruments, selectedStyles],
  );
  const currentTagKeywords = useMemo(
    () => [
      ...instruments.filter((instrument) => instrument !== 'custom'),
      customInstrument,
      ...selectedStyles.filter((style) => style !== 'custom'),
      customStyle,
      ...detailTemplates,
      details,
    ],
    [customInstrument, customStyle, detailTemplates, details, instruments, selectedStyles],
  );
  const hasSelectedInstrument = instruments.some((selectedInstrument) =>
    selectedInstrument === 'custom' ? customInstrument.trim().length > 0 : true,
  );
  const hasSelectedStyle = selectedStyles.some((selectedStyle) =>
    selectedStyle === 'custom' ? customStyle.trim().length > 0 : true,
  );
  const hasPromptCore = hasSelectedInstrument && hasSelectedStyle;
  const canGenerate = generatedPrompt.trim().length > 0 && hasPromptCore;
  const generationDeviceLabel = generationDevice ? generationDevice.toUpperCase() : '检测设备中';

  useEffect(() => {
    return () => {
      const waitState = generationWaitRef.current;
      if (waitState) waitState.abandoned = true;
      generationWaitRef.current = null;
    };
  }, []);

  useEffect(() => {
    const applyAgentMusicPrompt = (event: Event) => {
      const detail = (event as CustomEvent<AgentMusicPromptDetail>).detail;

      if (!detail) {
        return;
      }

      const detailTags = splitPlannerTags(detail.details);
      const detailTemplateValues = new Set<string>(
        detailTemplateOptions.map((option) => option.value),
      );
      const templateMatches = detailTags.filter((tag) => detailTemplateValues.has(tag));
      const customDetails = detailTags.filter((tag) => !detailTemplateValues.has(tag));

      setInstruments(selectTagValues(instrumentOptions, [detail.instrument], setCustomInstrument));
      setSelectedStyles(selectTagValues(styleOptions, [detail.style], setCustomStyle));
      setDetailTemplates(templateMatches);
      setDetails(customDetails.join(', '));

      if (
        typeof detail.duration === 'number' &&
        generationDurationOptions.includes(
          detail.duration as (typeof generationDurationOptions)[number],
        )
      ) {
        setGenerationDuration(detail.duration);
      }
    };

    window.addEventListener('agent:music-prompt', applyAgentMusicPrompt);

    return () => window.removeEventListener('agent:music-prompt', applyAgentMusicPrompt);
  }, []);

  useEffect(() => {
    setCurrentMusicRegulationTags(currentTagKeywords);
    return () => setCurrentMusicRegulationTags([]);
  }, [currentTagKeywords]);

  const handleInstrumentToggle = (value: string) => {
    setInstruments((selectedInstruments) => toggleTagSelection(selectedInstruments, value));
  };

  const handleStyleToggle = (value: string) => {
    setSelectedStyles((styles) => toggleTagSelection(styles, value));
  };

  const handleDetailTemplateToggle = (value: string) => {
    setDetailTemplates((templates) => toggleTagSelection(templates, value));
  };
  const handleInstrumentOnly = (value: string) => setInstruments([value]);
  const handleStyleOnly = (value: string) => setSelectedStyles([value]);
  const handleDetailTemplateOnly = (value: string) => setDetailTemplates([value]);
  const handleTagSelectorOpenChange = (id: string) => {
    setOpenTagSelectorId((currentId) => getNextOpenTagSelector(currentId, id));
  };
  const openTagEditor =
    openTagSelectorId === 'instrument'
      ? {
          colors: instrumentTagColors,
          customPlaceholder: 'erhu, hang drum, duduk...',
          customValue: customInstrument,
          onCustomChange: setCustomInstrument,
          onOnly: handleInstrumentOnly,
          onToggle: handleInstrumentToggle,
          options: instrumentOptions,
          selectedValues: instruments,
          title: '乐器',
        }
      : openTagSelectorId === 'style'
        ? {
            colors: styleTagColors,
            customPlaceholder: 'post-rock, lo-fi jazz, cinematic...',
            customValue: customStyle,
            onCustomChange: setCustomStyle,
            onOnly: handleStyleOnly,
            onToggle: handleStyleToggle,
            options: styleOptions,
            selectedValues: selectedStyles,
            title: '风格',
          }
        : openTagSelectorId === 'details'
          ? {
              colors: detailTagColors,
              onOnly: handleDetailTemplateOnly,
              onToggle: handleDetailTemplateToggle,
              options: detailTemplateOptions,
              selectedValues: detailTemplates,
              title: '细节',
            }
          : null;

  // The service has no cancel endpoint, so this only gives up waiting: the
  // invoke keeps running and its track still arrives in history via
  // MUSIC_GENERATED_EVENT once the background job finishes.
  const handleCancelGeneration = () => {
    const waitState = generationWaitRef.current;

    if (waitState) {
      waitState.abandoned = true;
    }

    generationWaitRef.current = null;
    setIsGenerating(false);
    onGeneratingChange?.(false);
    setGenerationNotice('已取消等待，后台可能仍在生成；完成后曲目会出现在「生成记录」中。');
  };

  const handleGenerate = async (
    request = { duration: generationDuration, prompt: generatedPrompt },
  ) => {
    if (!currentUser || disabled || generationWaitRef.current || request.duration < minimumSeconds)
      return;

    setError(null);
    setGenerationNotice(null);
    setIsGenerating(true);
    setGenerationDevice(null);
    const waitState = { abandoned: false };
    generationWaitRef.current = waitState;
    onGeneratingChange?.(true);
    const generationStartedAt = Date.now();

    try {
      void getMusicServiceHealth()
        .then((health) => {
          if (generationWaitRef.current !== waitState) return;
          setGenerationDevice(health.device || (health.gpuAvailable ? 'cuda' : 'cpu'));
        })
        .catch(() => {
          if (generationWaitRef.current !== waitState) return;
          setGenerationDevice('unknown');
        });

      const item = await generateMusic({
        ...request,
        userId: currentUser.id,
        username: currentUser.username,
      });

      if (waitState.abandoned) {
        // Cancelling a wait does not cancel the backend job.
        return;
      }
      if (!item?.id || !item.filePath?.trim()) throw new Error('生成的音乐文件不可用，请重试。');

      setGenerationNotice(
        `生成完成，耗时 ${formatTime((Date.now() - generationStartedAt) / 1000)}。`,
      );
      onGenerated(item);
    } catch (reason) {
      if (!waitState.abandoned) setError(describeFriendlyError(reason, '生成 WAV'));
    } finally {
      // Only the currently awaited run may touch shared wait state; a late
      // finishing run after cancel + regenerate must leave the new one alone.
      if (generationWaitRef.current === waitState) {
        generationWaitRef.current = null;
        setIsGenerating(false);
        onGeneratingChange?.(false);
      }
    }
  };

  useRegisterMusicGenerator(embedded, (request) => {
    if (disabled || generationWaitRef.current) return '正在生成音乐，请先等待完成或取消等待。';
    if (request.duration < minimumSeconds)
      return `本组每首至少需要 ${minimumSeconds} 秒，请调整推荐时长。`;
    setOpenTagSelectorId(null);
    void handleGenerate(request);
    return null;
  });

  return (
    <>
      {error ? (
        isTauriAvailable() ? (
          <div className={styles.errorBanner} role="alert">
            {error}
          </div>
        ) : (
          <div className={styles.environmentNotice} role="status">
            当前为浏览器预览，音乐生成需在桌面应用中使用。
          </div>
        )
      ) : null}
      {!error && generationNotice ? (
        <div className={styles.successBanner} role="status">
          {generationNotice}
        </div>
      ) : null}

      <MusicPromptForm
        embedded={embedded}
        minimumSeconds={minimumSeconds}
        generatedPrompt={generatedPrompt}
        instruments={instruments}
        customInstrument={customInstrument}
        selectedStyles={selectedStyles}
        customStyle={customStyle}
        detailTemplates={detailTemplates}
        details={details}
        openTagSelectorId={openTagSelectorId}
        onTagSelectorOpenChange={handleTagSelectorOpenChange}
        onDetailsChange={setDetails}
        isGenerating={isGenerating}
        generationDeviceLabel={generationDeviceLabel}
        onCancel={handleCancelGeneration}
        generationDuration={generationDuration}
        onDurationChange={setGenerationDuration}
        isSignedIn={Boolean(currentUser)}
        canGenerate={canGenerate && !disabled && generationDuration >= minimumSeconds}
        onSubmit={() => {
          if (canGenerate) void handleGenerate();
        }}
      />

      {openTagEditor ? (
        <TagEditorSheet
          title={openTagEditor.title}
          options={openTagEditor.options}
          selectedValues={openTagEditor.selectedValues}
          colors={openTagEditor.colors}
          customValue={openTagEditor.customValue}
          customPlaceholder={openTagEditor.customPlaceholder}
          onToggle={openTagEditor.onToggle}
          onOnly={openTagEditor.onOnly}
          onCustomChange={openTagEditor.onCustomChange}
          onClose={() => setOpenTagSelectorId(null)}
        />
      ) : null}
    </>
  );
}
