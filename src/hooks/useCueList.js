import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CUE_KEY } from '../constants.js';

let cueIdCounter = 1;
const makeCueId = () => `cue_${Date.now()}_${cueIdCounter++}`;

const normContinueMode = (v) => (v === 'follow' || v === 'continue' ? v : 'manual');
const clampPreWait = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(600, Math.max(0, n)) : 0;
};
const clampFadeSeconds = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(60, Math.max(0.1, n)) : 3;
};

export function normalizeCueItem(item) {
  if (!item) return null;
  if (typeof item === 'string') {
    return { id: makeCueId(), type: 'sound', source: 'keycap', code: item, memo: '', continueMode: 'manual', preWaitSec: 0 };
  }
  if (typeof item === 'object') {
    if (item.type === 'divider') {
      return {
        id: item.id || makeCueId(),
        type: 'divider',
        title: item.title || '구분선',
      };
    }
    if (item.type === 'fade') {
      return {
        id: item.id || makeCueId(),
        type: 'fade',
        target: item.target === 'all' ? 'all' : 'bgm',
        seconds: clampFadeSeconds(item.seconds),
        memo: item.memo || '',
        continueMode: normContinueMode(item.continueMode),
        preWaitSec: clampPreWait(item.preWaitSec),
      };
    }
    if (item.code) {
      const isLocal = item.source === 'local' || String(item.code).startsWith('local_');
      return {
        id: item.id || makeCueId(),
        type: 'sound',
        source: isLocal ? 'local' : 'keycap',
        code: item.code,
        soundLabel: item.soundLabel || '',
        audioType: item.audioType || 'bgm',
        loop: item.loop ?? false,
        volume: item.volume ?? 1.0,
        memo: item.memo || '',
        soundId: item.soundId || null,
        continueMode: normContinueMode(item.continueMode),
        preWaitSec: clampPreWait(item.preWaitSec),
      };
    }
  }
  return null;
}

export function normalizeCueList(list) {
  if (!Array.isArray(list)) return [];
  return list.map(normalizeCueItem).filter(Boolean);
}

export function useCueList({ mappingsRef, playSfx, handleBGMPlayback, fadeOutBGM, fadeOutSfx, getActiveBgmCodes, getPlayingSfxCodes, showToast, onRemoveLocalCodes, resolveCueSound, onCueFired }) {
  const [cueList, setCueListRaw] = useState(() => {
    const saved = localStorage.getItem(CUE_KEY);
    if (saved) {
      try {
        return normalizeCueList(JSON.parse(saved));
      } catch {
        return [];
      }
    }
    return [];
  });

  // cueIndex: 방금 실행된 큐의 인덱스 (-1이면 첫 번째 큐가 대기 상태)
  const [cueIndex, setCueIndex] = useState(-1);
  const [isCueMode, setIsCueMode] = useState(false);
  const [cueAddSelection, setCueAddSelection] = useState('');

  const cueListRef = useRef(cueList);
  const cueIndexRef = useRef(cueIndex);
  const isCueModeRef = useRef(isCueMode);

  useEffect(() => { cueListRef.current = cueList; }, [cueList]);
  useEffect(() => { cueIndexRef.current = cueIndex; }, [cueIndex]);
  useEffect(() => { isCueModeRef.current = isCueMode; }, [isCueMode]);

  const setCueList = useCallback((updater) => {
    setCueListRaw((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      return normalizeCueList(next);
    });
  }, []);

  useEffect(() => {
    const id = setTimeout(() => localStorage.setItem(CUE_KEY, JSON.stringify(cueList)), 300);
    return () => clearTimeout(id);
  }, [cueList]);

  // 현재 cueIndex 이후 가장 먼저 나오는 실제 사운드 큐의 인덱스
  const nextPlayableIndex = useMemo(() => {
    for (let i = cueIndex + 1; i < cueList.length; i++) {
      if (cueList[i]?.type !== 'divider') return i;
    }
    return -1;
  }, [cueList, cueIndex]);

  const nextCueItem = nextPlayableIndex >= 0 ? cueList[nextPlayableIndex] : null;
  const nextCueCode = nextCueItem?.code || null;

  // 자동 진행(프리웨이트·오토 팔로우) 타이머: itemId -> timeoutId[]
  const timersRef = useRef(new Map());
  const timersPausedRef = useRef(false);
  const armTimer = useCallback((id, t) => {
    t.due = Date.now() + t.left;
    t.tid = setTimeout(() => {
      const rest = (timersRef.current.get(id) || []).filter(x => x !== t);
      if (rest.length) timersRef.current.set(id, rest); else timersRef.current.delete(id);
      t.fn();
    }, t.left);
  }, []);
  const addItemTimer = useCallback((id, fn, ms) => {
    const t = { fn, left: ms, due: 0, tid: null };
    const arr = timersRef.current.get(id) || [];
    arr.push(t);
    timersRef.current.set(id, arr);
    if (!timersPausedRef.current) armTimer(id, t);
  }, [armTimer]);
  const clearItemTimers = useCallback((id) => {
    const arr = timersRef.current.get(id);
    if (arr) arr.forEach(t => clearTimeout(t.tid));
    timersRef.current.delete(id);
  }, []);
  const cancelCueTimers = useCallback(() => {
    timersRef.current.forEach(arr => arr.forEach(t => clearTimeout(t.tid)));
    timersRef.current.clear();
    timersPausedRef.current = false;
  }, []);
  // 일시정지: 프리웨이트·자동 진행의 남은 시간을 보존한다
  const setCueTimersPaused = useCallback((on) => {
    if (timersPausedRef.current === on) return;
    timersPausedRef.current = on;
    timersRef.current.forEach((arr, id) => arr.forEach(t => {
      if (on) { clearTimeout(t.tid); t.left = Math.max(0, t.due - Date.now()); }
      else armTimer(id, t);
    }));
  }, [armTimer]);

  const runCueRef = useRef(() => {});

  // 큐 1건을 실제로 실행하고, 그 큐가 울리는 시간(초)을 돌려준다.
  // 루프 BGM처럼 끝을 알 수 없으면 Infinity, 음원이 없으면 0.
  const executeCueItem = useCallback((item) => {
    if (item.type === 'fade') {
      (getActiveBgmCodes?.() || []).forEach(code => fadeOutBGM?.(code, item.seconds));
      if (item.target === 'all') {
        (getPlayingSfxCodes?.() || []).forEach(code => fadeOutSfx?.(code, item.seconds));
      }
      return item.seconds || 0;
    }
    // 큐에 기록된 soundId가 있으면 그 음원을 직접 찾는다 — 효과음 뱅크를 바꿔도
    // 큐는 원래 지정한 음원이 재생된다(뱅크 독립). 없을 때만 키 코드로 찾는다.
    let soundObj = null;
    if (item.soundId && resolveCueSound) {
      try { soundObj = resolveCueSound(item); } catch { soundObj = null; }
    }
    // 지정한 음원이 준비되지 않았다고 같은 키의 '다른' 음원을 대신 내지는 않는다
    if (!soundObj) soundObj = mappingsRef.current.find(s => s.code === item.code && (!item.soundId || s.isLocalCue || s.soundId === item.soundId));
    if (!soundObj || !soundObj.audioBuffer) {
      showToast('음원이 준비되지 않아 재생하지 못했습니다. 다음 큐로 넘어갑니다.', 'error');
      return 0;
    }
    // 큐는 항상 '재생'이다 — 같은 음원이 울리는 중이어도 끄지 않고 처음부터 다시 낸다
    if (soundObj.type === 'sfx') playSfx(soundObj, 'play');
    else handleBGMPlayback(soundObj, 'play');
    const bufDur = soundObj.audioBuffer.duration;
    const segEnd = typeof soundObj.endSec === 'number' ? Math.min(soundObj.endSec, bufDur) : bufDur;
    const segDur = Math.max(0, segEnd - (soundObj.startSec || 0));
    return soundObj.loop ? Infinity : segDur;
  }, [mappingsRef, playSfx, handleBGMPlayback, fadeOutBGM, fadeOutSfx, getActiveBgmCodes, getPlayingSfxCodes, showToast, resolveCueSound]);

  // 특정 인덱스의 큐를 실행한다. 프리웨이트가 있으면 그만큼 늦게 울리고,
  // 진행 방식(continueMode)에 따라 다음 큐를 자동으로 이어 붙인다.
  // 다음 큐는 실행 시점의 번호가 아니라, 이어 붙이는 순간의 목록에서 이 큐 다음 줄이다.
  const runCue = useCallback((targetIndex) => {
    const list = cueListRef.current;
    const item = list[targetIndex];
    if (!item || item.type === 'divider') return;

    setCueIndex(targetIndex);
    clearItemTimers(item.id);

    const currentOf = () => cueListRef.current.find(c => c.id === item.id);
    const chainNext = () => {
      const now = cueListRef.current;
      const from = now.findIndex(c => c.id === item.id);
      if (from < 0) return;
      for (let i = from + 1; i < now.length; i++) {
        if (now[i]?.type !== 'divider') { runCueRef.current(i); return; }
      }
    };
    const fire = () => {
      const cur = currentOf() || item;
      onCueFired?.(cur);
      const durSec = executeCueItem(cur);
      if (cur.continueMode === 'continue') {
        // 이 큐가 시작되자마자 다음 큐도 시작 (다음 큐의 프리웨이트는 그대로 적용)
        chainNext();
      } else if (cur.continueMode === 'follow' && Number.isFinite(durSec)) {
        // follow: 이 큐가 끝나는 시점에 다음 큐 실행 (루프처럼 끝을 알 수 없으면 연결 안 함)
        addItemTimer(item.id, () => { if (currentOf()?.continueMode === 'follow') chainNext(); }, durSec * 1000);
      }
    };

    const pre = item.preWaitSec || 0;
    if (pre > 0) addItemTimer(item.id, fire, pre * 1000);
    else fire();
  }, [executeCueItem, addItemTimer, clearItemTimers, onCueFired]);

  useEffect(() => { runCueRef.current = runCue; }, [runCue]);

  // 손으로 실행하면(GO·바로 실행) 아직 터지지 않은 자동 진행·시작 전 대기를 모두 버린다
  const playCueAtIndex = useCallback((targetIndex) => {
    const item = cueListRef.current[targetIndex];
    if (!item || item.type === 'divider') return;
    timersRef.current.forEach(arr => arr.forEach(t => clearTimeout(t.tid)));
    timersRef.current.clear();
    runCue(targetIndex);
  }, [runCue]);

  const triggerNextCue = useCallback(() => {
    const list = cueListRef.current;
    if (list.length === 0) {
      showToast('등록된 큐가 없습니다', 'error');
      return;
    }

    let targetIndex = -1;
    for (let i = cueIndexRef.current + 1; i < list.length; i++) {
      if (list[i]?.type !== 'divider') {
        targetIndex = i;
        break;
      }
    }

    if (targetIndex === -1) {
      showToast('마지막 큐입니다', 'success');
      return;
    }

    playCueAtIndex(targetIndex);
  }, [playCueAtIndex, showToast]);

  // 특정 큐를 '다음 대기(NEXT)' 상태로 지정
  const selectNextCue = useCallback((targetIndex) => {
    const list = cueListRef.current;
    if (targetIndex < 0 || targetIndex >= list.length) return;
    setCueIndex(targetIndex - 1);
  }, []);

  // 대기 큐 커서를 이전/다음 사운드 큐로 이동
  const stepNextCue = useCallback((direction) => {
    const list = cueListRef.current;
    if (list.length === 0) return;

    let currentNext = list.length;
    for (let i = cueIndexRef.current + 1; i < list.length; i++) {
      if (list[i]?.type !== 'divider') {
        currentNext = i;
        break;
      }
    }

    if (direction > 0) {
      for (let i = currentNext + 1; i < list.length; i++) {
        if (list[i]?.type !== 'divider') {
          setCueIndex(i - 1);
          return;
        }
      }
    } else if (direction < 0) {
      const startFrom = currentNext >= list.length ? list.length - 1 : currentNext - 1;
      for (let i = startFrom; i >= 0; i--) {
        if (list[i]?.type !== 'divider') {
          setCueIndex(i - 1);
          return;
        }
      }
    }
  }, []);

  const resetCue = useCallback(() => {
    cancelCueTimers();
    setCueIndex(-1);
    showToast('큐가 처음으로 이동했습니다', 'success');
  }, [showToast, cancelCueTimers]);

  // snapshot: 큐를 만들 때 그 키에 배치돼 있던 음원의 정보. soundId가 있으면
  // 나중에 뱅크가 바뀌어도 이 음원이 그대로 재생된다.
  const addCue = useCallback((code, memo = '', snapshot = null) => {
    if (!code) return;
    setCueListRaw(prev => [
      ...prev,
      {
        id: makeCueId(),
        type: 'sound',
        source: 'keycap',
        code,
        memo,
        soundId: snapshot?.soundId || null,
        soundLabel: snapshot?.soundLabel || '',
        audioType: snapshot?.audioType || 'bgm',
        loop: snapshot?.loop ?? false,
        volume: snapshot?.volume ?? 1.0,
        continueMode: 'manual',
        preWaitSec: 0,
      },
    ]);
    setCueAddSelection('');
  }, []);

  const addFadeCue = useCallback(() => {
    setCueListRaw(prev => [
      ...prev,
      { id: makeCueId(), type: 'fade', target: 'bgm', seconds: 3, memo: '', continueMode: 'manual', preWaitSec: 0 },
    ]);
  }, []);

  const addLocalCue = useCallback(({
    code,
    soundLabel,
    audioType = 'bgm',
    loop = false,
    volume = 1.0,
    memo = '',
    soundId = null,
  }) => {
    if (!code) return;
    setCueListRaw(prev => [
      ...prev,
      {
        id: makeCueId(),
        type: 'sound',
        source: 'local',
        code,
        soundLabel: soundLabel || '로컬 음원',
        audioType,
        loop,
        volume,
        memo,
        soundId,
        continueMode: 'manual',
        preWaitSec: 0,
      },
    ]);
  }, []);

  const addDivider = useCallback((title = '식순 구분') => {
    setCueListRaw(prev => [...prev, { id: makeCueId(), type: 'divider', title: title.trim() || '식순 구분' }]);
  }, []);

  const updateCueItem = useCallback((idx, patch) => {
    setCueListRaw(prev => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  }, []);

  const updateLocalCueByCode = useCallback((code, patch) => {
    setCueListRaw(prev =>
      prev.map(item => (item.code === code ? { ...item, ...patch } : item))
    );
  }, []);

  const removeCue = useCallback((idx) => {
    const current = cueListRef.current;
    const removed = current[idx];
    if (removed) clearItemTimers(removed.id);
    const nextList = current.filter((_, i) => i !== idx);
    setCueListRaw(nextList);
    setCueIndex(prev => (idx <= prev ? Math.max(-1, prev - 1) : prev));

    if (removed?.source === 'local' && removed.code) {
      const stillUsed = nextList.some(item => item.code === removed.code);
      if (!stillUsed) onRemoveLocalCodes?.([removed.code]);
    }
  }, [onRemoveLocalCodes, clearItemTimers]);

  const moveCue = useCallback((idx, dir) => {
    const current = cueListRef.current;
    const target = idx + dir;
    if (target < 0 || target >= current.length) return;
    const next = [...current];
    [next[idx], next[target]] = [next[target], next[idx]];
    cueListRef.current = next;
    setCueListRaw(next);
    // GO 포인터가 스왑된 큐 중 하나를 가리키고 있으면 그 큐를 따라 함께 이동한다
    // (removeCue의 인덱스 보정과 같은 이유 — 포인터가 엉뚱한 큐를 가리키면 안 된다)
    // 방금 실행한 큐와 자리를 바꾼 경우에는 대기 중이던 큐가 계속 대기하게 한다
    const ci = cueIndexRef.current;
    let nextCi = ci;
    if (ci === idx || ci === target) {
      const waiting = current.slice(ci + 1).find(c => c.type !== 'divider');
      nextCi = waiting ? next.findIndex(c => c.id === waiting.id) - 1 : (ci === idx ? target : idx);
    }
    if (nextCi !== ci) {
      cueIndexRef.current = nextCi;
      setCueIndex(nextCi);
    }
  }, []);

  const clearCueList = useCallback(() => {
    const localCodes = Array.from(
      new Set(
        cueListRef.current
          .filter(item => item.source === 'local' && item.code)
          .map(item => item.code)
      )
    );
    cancelCueTimers();
    setCueListRaw([]);
    setCueIndex(-1);
    if (localCodes.length > 0) onRemoveLocalCodes?.(localCodes);
  }, [onRemoveLocalCodes, cancelCueTimers]);

  return {
    cueList,
    cueIndex,
    nextPlayableIndex,
    nextCueItem,
    nextCueCode,
    isCueMode,
    setIsCueMode,
    cueAddSelection,
    setCueAddSelection,
    isCueModeRef,
    triggerNextCue,
    playCueAtIndex,
    selectNextCue,
    stepNextCue,
    resetCue,
    addCue,
    addLocalCue,
    addDivider,
    addFadeCue,
    cancelCueTimers,
    updateCueItem,
    updateLocalCueByCode,
    removeCue,
    moveCue,
    clearCueList,
    setCueList,
    setCueIndex,
    setCueTimersPaused,
  };
}
