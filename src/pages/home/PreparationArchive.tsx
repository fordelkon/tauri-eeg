import { useState } from 'react';
import FolderOpenRoundedIcon from '@mui/icons-material/FolderOpenRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import ExperimentRunHistory from '../../experiment/ExperimentRunHistory';
import guide from './ExperimentPreparation.module.css';

export default function PreparationArchive() {
  const [opened, setOpened] = useState(false);
  return (
    <details
      className={guide.afterExperiment}
      onToggle={(event) => {
        const archive = event.currentTarget;
        if (event.target !== archive || !archive.open) return;
        setOpened(true);
        if (opened) archive.scrollIntoView({ block: 'nearest' });
      }}
    >
      <summary>
        <FolderOpenRoundedIcon aria-hidden="true" fontSize="small" />
        <span>
          <strong>实验归档</strong>
          <span>核验 BDF、自动分窗与导出日志</span>
        </span>
        <ExpandMoreRoundedIcon aria-hidden="true" fontSize="small" />
      </summary>
      {opened && <ExperimentRunHistory />}
    </details>
  );
}
