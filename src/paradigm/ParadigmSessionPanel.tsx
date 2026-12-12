import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { getParadigmSessionStatus } from './paradigmSessionStatus';
import { ParadigmRunLifecycle, type ParadigmRun } from './paradigmRunLifecycle';
import ParadigmRunner from './ParadigmRunner';
import ParadigmSetupPanel, { type ParadigmStartRequest } from './ParadigmSetupPanel';
import { toLibraryErrorMessage } from './paradigmSessionKinds';

export type PreparedParadigm = {
  preparedKind?: ParadigmStartRequest['sessionKind'];
  preparedSubjectId?: string;
};

export default function ParadigmSessionPanel(props: PreparedParadigm) {
  const { currentUser } = useAuth();
  const [run, setRun] = useState<ParadigmRun | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const owner = useRef<ParadigmRunLifecycle | null>(null);
  const mounted = useRef(false);
  const leaveSession = useCallback(() => {
    const current = owner.current;
    owner.current = null;
    void current?.leave().catch((failure) => console.error('关闭未完成的范式失败', failure));
  }, []);
  useEffect(() => {
    mounted.current = true;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!getParadigmSessionStatus().active) return;
      event.preventDefault();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      mounted.current = false;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      // StrictMode and Fast Refresh may reattach this same owner in the
      // same turn. Only a real unmount should interrupt the run.
      queueMicrotask(() => {
        if (!mounted.current) leaveSession();
      });
    };
  }, [leaveSession]);

  const handleStartSession = async (request: ParadigmStartRequest) => {
    if (owner.current) return;
    const attempt = new ParadigmRunLifecycle();
    owner.current = attempt;
    setPending(true);
    setError(null);
    try {
      const started = await attempt.start(request, currentUser?.id ?? null);
      if (mounted.current && owner.current === attempt) setRun(started);
    } catch (failure) {
      if (!mounted.current || owner.current !== attempt) return;
      owner.current = null;
      setError(toLibraryErrorMessage(failure));
    } finally {
      if (mounted.current) setPending(false);
    }
  };
  return run ? (
    <ParadigmRunner
      key={run.request.runId}
      {...run}
      onExitToSetup={() => {
        leaveSession();
        setRun(null);
      }}
    />
  ) : (
    <ParadigmSetupPanel
      {...props}
      onStartSession={(request) => void handleStartSession(request)}
      startPending={pending}
      startError={error}
    />
  );
}
