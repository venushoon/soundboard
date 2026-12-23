import { useEffect, useMemo, useRef, useState } from 'react';
import { SFX_CODES, formatTime } from '../constants.js';

const PAD_STRIPES = {
  green: '#3fae6b', emerald: '#3fae6b', lime: '#3fae6b', teal: '#3fae6b',
  red: '#d4574a', rose: '#d4574a', pink: '#d4574a',
  amber: '#d9a21b', yellow: '#d9a21b', orange: '#d9a21b',
  blue: '#4a8fd4', cyan: '#4a8fd4', sky: '#4a8fd4',
  purple: '#8d76c9', violet: '#8d76c9', indigo: '#8d76c9', fuchsia: '#8d76c9',
};
const stripeOf = (cls = '') => PAD_STRIPES[cls.split('-')[1]] || '#7c8187';

const CONTINUE_LABEL = { manual: '수동', follow: '끝나면 다음', continue: '동시에 다음' };

// 식순이 비어 있을 때 사용자가 눌러서 채우는 예시 (라이브러리 음원 이름 기준)
const EXAMPLE_SHOW = [
  ['객석 입장 음악', '바람 소리'], ['암전, 심장박동', '심장박동'], ['MC 등장', '등장 효과음'],
  ['시상 발표 드럼롤', '두구두구 드럼롤'], ['수상자 팡파레', '빠밤 팡파레'], ['객석 박수', '박수'],
  ['퀴즈 정답', '정답 딩동댕'], ['퀴즈 오답', '오답 땡'], ['엔딩 환호', '환호성'],
];

const segmentOf = (sound, buffer) => {
  const start = Math.max(0, sound?.startSec || 0);
  const end = typeof sound?.endSec === 'number' ? Math.min(sound.endSec, buffer.duration) : buffer.duration;
  return [start, Math.max(start, end)];
};

const peaksOf = (buffer, start, end, n) => {
  const data = buffer.getChannelData(0);
  const a = Math.floor(start * buffer.sampleRate);
  const b = Math.min(data.length, Math.floor(end * buffer.sampleRate));
  const size = Math.max(1, Math.floor((b - a) / n));
  const out = [];
  for (let i = 0; i < n; i++) {
    let peak = 0;
    const stride = Math.max(1, Math.floor(size / 200));
    for (let j = a + i * size; j < Math.min(b, a + (i + 1) * size); j += stride) peak = Math.max(peak, Math.abs(data[j]));
    out.push(peak);
  }
  const max = Math.max(...out, 0.01);
  return out.map(v => v / max);
};

function Waveform({ buffer, sound, progress = 0, bars = 110 }) {
  const startSec = sound?.startSec || 0;
  const endSec = sound?.endSec;
  const peaks = useMemo(() => {
    if (!buffer) return null;
    const [s, e] = segmentOf({ startSec, endSec }, buffer);
    return peaksOf(buffer, s, e, bars);
  }, [buffer, startSec, endSec, bars]);
  if (!peaks) return <div className="sc-wave sc-wave-empty">{sound ? '파형 불러오는 중' : ''}</div>;
  return (
    <div className="sc-wave" aria-hidden="true">
      {peaks.map((p, i) => <i key={i} className={i / bars < progress ? 'p' : undefined} style={{ height: `${Math.max(6, p * 100)}%` }} />)}
    </div>
  );
}

function Mixer({ getBusVolumes, setBusVolume, getBusLevel }) {
  const [vol, setVol] = useState(getBusVolumes);
  const bars = useRef({});
  useEffect(() => {
    let raf = 0;
    const held = {};
    const loop = () => {
      for (const bus of ['bgm', 'sfx', 'master']) {
        held[bus] = Math.max(getBusLevel(bus), (held[bus] || 0) * 0.9);
        const el = bars.current[bus];
        if (el) el.style.clipPath = `inset(${100 - held[bus] * 100}% 0 0 0)`;
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [getBusLevel]);
  return (
    <section className="sc-mix" aria-label="출력 믹서">
      {[['bgm', '배경음'], ['sfx', '효과음'], ['master', '전체']].map(([bus, label]) => (
        <div key={bus} className="sc-strip">
          <div className="sc-meter"><span ref={(el) => { bars.current[bus] = el; }} /></div>
          <input
            type="range" min="0" max="1.2" step="0.01" value={vol[bus]}
            aria-label={`${label} 음량`}
            className="sc-fader"
            onChange={(e) => { const v = Number(e.target.value); setVol(p => ({ ...p, [bus]: v })); setBusVolume(bus, v); }}
            onDoubleClick={() => { setVol(p => ({ ...p, [bus]: 1 })); setBusVolume(bus, 1); }}
            onPointerUp={(e) => e.currentTarget.blur()}
          />
          <small>{label}<b>{Math.round(vol[bus] * 100)}</b></small>
        </div>
      ))}
    </section>
  );
}

// 입력을 마친 뒤(Enter·포커스 이탈)에만 반영하는 입력칸. 값이 바뀌면 다시 그린다.
function Commit({ value, onCommit, ...rest }) {
  return (
    <input
      key={String(value)} defaultValue={value}
      onBlur={(e) => { if (e.target.value !== String(value)) onCommit(e.target.value); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      {...rest}
    />
  );
}

const seconds = (v, max = 60) => Math.min(max, Math.max(0, Math.round((Number(v) || 0) * 10) / 10));

const READY_LABEL = { loading: '불러오는 중', failed: '불러오기 실패', missing: '음원 없음' };

export default function ShowConsole({
  cueList, cueIndex, nextPlayableIndex, getSound, library, mappings, getBuffer, cueReady,
  go, fireCue, selectNextCue, resetCue, showStartedAt, firedByCode, lastFiredCode,
  addCue, addLibraryCue, addFadeCue, addDivider, updateCueItem, removeCue, moveCue, onSoundPatch,
  bgmUIStates, sfxPlayingCodes, getPlaybackInfo, stopCode,
  locked, paused, togglePause, panic, panicFading, onPad, sfxBank, switchSfxBank,
  getBusVolumes, setBusVolume, getBusLevel, isDucking, toggleDuck,
}) {
  const [selectedId, setSelectedId] = useState(null);
  const [, setTick] = useState(0);
  const playingCodes = useMemo(
    () => [...new Set([...Object.keys(bgmUIStates).filter(c => bgmUIStates[c]), ...sfxPlayingCodes])],
    [bgmUIStates, sfxPlayingCodes],
  );
  const busy = playingCodes.length > 0;
  useEffect(() => {
    if (!busy) return undefined;
    const id = setInterval(() => setTick(t => t + 1), 100);
    return () => clearInterval(id);
  }, [busy]);

  // 공연 경과 시간: 첫 큐 실제 실행부터 처음으로 되돌릴 때까지 (탭을 다녀와도 유지)
  const [, setSecond] = useState(0);
  useEffect(() => {
    if (!showStartedAt) return undefined;
    const id = setInterval(() => setSecond(s => s + 1), 1000);
    return () => clearInterval(id);
  }, [showStartedAt]);

  const soundOfItem = (item) => {
    if (!item || item.type !== 'sound') return null;
    const meta = item.soundId ? library.find(s => s.id === item.soundId) : null;
    const key = getSound(item.code);
    return {
      meta,
      name: meta?.name || item.soundLabel || key?.soundLabel || '음원 없음',
      startSec: meta?.startSec ?? key?.startSec ?? 0,
      endSec: meta ? meta.endSec : key?.endSec,
    };
  };
  const durationOf = (item) => {
    const buf = getBuffer(item);
    const s = soundOfItem(item);
    if (buf) { const [a, b] = segmentOf(s, buf); return b - a; }
    return s?.meta?.durationSec ?? null;
  };
  const isLive = (item) => item.type === 'sound' && playingCodes.includes(item.code) && firedByCode[item.code] === item.id;
  const progressOf = (code) => {
    const info = getPlaybackInfo(code);
    return info && info.duration > 0 ? Math.min(1, info.elapsed / info.duration) : 0;
  };

  // 선택한 큐가 GO로 지나가면 설정창은 다시 대기 큐를 따라간다
  useEffect(() => { setSelectedId(null); }, [cueIndex]);
  const selIdx = selectedId ? cueList.findIndex(i => i.id === selectedId) : -1;
  const inspIdx = selIdx >= 0 ? selIdx : nextPlayableIndex;
  const insp = inspIdx >= 0 ? cueList[inspIdx] : null;
  const inspSound = soundOfItem(insp);

  const bodyRef = useRef(null);
  useEffect(() => {
    bodyRef.current?.querySelector('tr.next')?.scrollIntoView({ block: 'nearest' });
  }, [nextPlayableIndex]);

  const numberOf = useMemo(() => {
    let n = 0;
    return cueList.map(i => (i.type === 'divider' ? null : ++n));
  }, [cueList]);

  // 상단 '지금 재생': 마지막으로 실행한 큐가 울리면 그것, 아니면 울리는 첫 음원
  const mainCode = playingCodes.includes(lastFiredCode) ? lastFiredCode : playingCodes[0];
  const nameOfCode = (code) => {
    const id = firedByCode[code];
    const i = cueList.findIndex(c => c.id === id);
    if (i >= 0) return `${numberOf[i]}번 ${cueList[i].memo || soundOfItem(cueList[i]).name}`;
    return getSound(code)?.soundLabel || '음원';
  };
  const mainItem = cueList.find(c => c.id === firedByCode[mainCode]);
  const mainInfo = mainCode ? getPlaybackInfo(mainCode) : null;
  const mainBuffer = mainItem ? getBuffer(mainItem) : getSound(mainCode)?.audioBuffer;
  const mainSound = mainItem ? soundOfItem(mainItem) : getSound(mainCode);
  const remain = mainInfo ? Math.max(0, mainInfo.duration - mainInfo.elapsed) : 0;
  const mainLoops = mainItem ? mainItem.loop : getSound(mainCode)?.loop;

  const next = nextPlayableIndex >= 0 ? cueList[nextPlayableIndex] : null;
  const nextName = !next ? (cueList.length ? '마지막 큐까지 실행' : '큐 없음')
    : `${numberOf[nextPlayableIndex]}번 ${next.type === 'fade' ? (next.memo || '페이드 아웃') : (next.memo || soundOfItem(next).name)}`;

  const loadExample = () => {
    EXAMPLE_SHOW.forEach(([memo, soundName]) => {
      const s = library.find(x => x.name === soundName);
      if (s) addLibraryCue(s.id, memo);
    });
  };

  const addFromSelect = (value) => {
    const [kind, id] = value.split(':');
    if (kind === 'key') addCue(id);
    else if (kind === 'lib') addLibraryCue(id);
  };

  const elapsedShow = showStartedAt ? Math.floor((Date.now() - showStartedAt) / 1000) : 0;

  return (
    <div className="sc">
      <div className="sc-top">
        <button className={`sc-go ${paused ? 'is-paused' : ''}`} onClick={go} aria-label={paused ? '재개' : `GO, ${nextName}`}>
          <b>{paused ? '재개' : 'GO'}</b><small>{paused ? '일시정지 중' : nextName}</small>
        </button>
        <div className="sc-now">
          <div className="sc-now-head">
            <strong>{mainCode ? nameOfCode(mainCode) : '재생 중인 음원 없음'}</strong>
            {mainCode && mainLoops && <em>반복</em>}
          </div>
          <div className={`sc-remain ${mainCode ? '' : 'idle'}`}>{mainCode ? `-${formatTime(remain)}.${Math.floor((remain % 1) * 10)}` : '0:00.0'}</div>
          <Waveform buffer={mainCode ? mainBuffer : null} sound={mainCode ? mainSound : null} progress={mainCode ? progressOf(mainCode) : 0} />
          <div className="sc-chips">
            {playingCodes.map(code => (
              <button key={code} onClick={() => stopCode(code)} title="이 음원만 정지">{nameOfCode(code)}{bgmUIStates[code] === 'paused' ? ' (멈춤)' : ''} ×</button>
            ))}
          </div>
        </div>
        <div className="sc-transport">
          <button className={`sc-panic ${panicFading ? 'is-fading' : ''}`} onClick={panic}>{panicFading ? '정지 중' : '전체 정지'}<small>{panicFading ? '한 번 더 누르면 즉시' : 'Esc · 두 번 누르면 즉시'}</small></button>
          <div>
            <button onClick={togglePause} aria-pressed={paused}>{paused ? '재개' : '일시정지'}<small>P</small></button>
            <button onClick={toggleDuck} aria-pressed={isDucking}>덕킹<small>`</small></button>
          </div>
        </div>
      </div>

      <div className="sc-mid">
        <section className="sc-list">
          <div className="sc-tablewrap" ref={bodyRef}>
            <table>
              <thead><tr><th>번호</th><th>큐 이름</th><th className="sc-hide">음원</th><th className="r">길이</th><th>진행</th><th>상태</th></tr></thead>
              <tbody>
                {cueList.map((item, i) => {
                  const live = isLive(item);
                  const isNext = i === nextPlayableIndex;
                  const cls = [live ? 'live' : isNext ? 'next' : i <= cueIndex ? 'done' : '', i === inspIdx ? 'sel' : ''].join(' ');
                  const pick = () => { setSelectedId(item.id); if (item.type !== 'divider') selectNextCue(i); };
                  if (item.type === 'divider') {
                    return <tr key={item.id} className={`div ${cls}`} onClick={pick}><td colSpan={6}>{item.title}</td></tr>;
                  }
                  const s = soundOfItem(item);
                  const ready = cueReady.of(item);
                  const dur = item.type === 'fade' ? item.seconds : durationOf(item);
                  return (
                    <tr key={item.id} className={cls} onClick={pick} onDoubleClick={locked ? undefined : () => fireCue(i)}>
                      <td className="n">{numberOf[i]}</td>
                      <td className="t">{item.type === 'fade' ? (item.memo || '페이드 아웃') : (item.memo || s.name)}</td>
                      <td className="m sc-hide">{item.type === 'fade' ? (item.target === 'all' ? '전체 음원' : '배경음') : s.name}</td>
                      <td className="r">{item.loop ? '반복' : dur == null ? '-' : `${formatTime(dur)}.${Math.floor((dur % 1) * 10)}`}</td>
                      <td className="m">{item.preWaitSec > 0 ? `${item.preWaitSec}초 뒤 · ` : ''}{CONTINUE_LABEL[item.continueMode]}</td>
                      <td className="s">
                        {live ? <>{bgmUIStates[item.code] === 'fading' ? '페이드' : bgmUIStates[item.code] === 'paused' ? '멈춤' : '재생 중'}<i style={{ width: `${progressOf(item.code) * 100}%` }} /></> : ready !== 'ready' ? <span className={ready === 'loading' ? 'sc-loading' : 'sc-bad'}>{READY_LABEL[ready]}</span> : isNext ? '대기' : i <= cueIndex ? '끝남' : <span className="sc-ready">준비됨</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {cueList.length === 0 && (
              <div className="sc-empty">
                <p>식순이 비어 있습니다. 아래에서 음원을 골라 큐를 추가하세요.</p>
                {!locked && library.length > 0 && <button onClick={loadExample}>예시 식순 불러오기</button>}
              </div>
            )}
          </div>
          <div className="sc-listbar">
            {!locked && (
              <>
                <select value="" aria-label="큐 추가" onChange={(e) => { addFromSelect(e.target.value); e.target.blur(); }}>
                  <option value="">+ 음원 큐 추가</option>
                  <optgroup label="라이브러리">
                    {library.map(s => <option key={s.id} value={`lib:${s.id}`}>{s.name}</option>)}
                  </optgroup>
                  <optgroup label="자판 (현재 뱅크)">
                    {mappings.filter(m => m.soundId).map(m => <option key={m.code} value={`key:${m.code}`}>{m.keyLabel} · {m.soundLabel}</option>)}
                  </optgroup>
                </select>
                <button onClick={addFadeCue}>+ 페이드</button>
                <button onClick={() => addDivider('식순 구분')}>+ 구분선</button>
              </>
            )}
            {cueReady.total > 0 && (
              <span className={`sc-readiness ${cueReady.ready === cueReady.total ? 'ok' : 'bad'}`} role="status">
                {cueReady.ready === cueReady.total ? '✓' : '⚠'} 큐 {cueReady.total}개 중 {cueReady.ready}개 준비됨
              </span>
            )}
            {cueReady.failed && <button onClick={cueReady.retry}>다시 불러오기</button>}
            <span className="sc-elapsed">진행 {formatTime(elapsedShow)}</span>
            <button disabled={locked} title={locked ? '공연 모드에서는 잠깁니다' : undefined} onClick={() => { resetCue(); setSelectedId(null); }}>처음으로</button>
          </div>
        </section>

        <aside className="sc-insp">
          {!insp ? <p className="sc-dim">큐를 누르면 설정이 여기에 표시됩니다.</p> : insp.type === 'divider' ? (
            <>
              <h2>구분선</h2>
              <label>제목<Commit value={insp.title} disabled={locked} onCommit={(v) => updateCueItem(inspIdx, { title: v.trim() || '식순 구분' })} /></label>
            </>
          ) : (
            <>
              <h2>{inspIdx === nextPlayableIndex ? '대기' : '선택'} 큐 {numberOf[inspIdx]}번 설정</h2>
              {insp.type === 'sound' && <div className="sc-trim"><Waveform buffer={getBuffer(insp)} sound={inspSound} bars={48} progress={isLive(insp) ? progressOf(insp.code) : 0} /></div>}
              <label>이름<Commit value={insp.memo} placeholder={inspSound?.name || '페이드 아웃'} disabled={locked} onCommit={(v) => updateCueItem(inspIdx, { memo: v.trim() })} /></label>
              {insp.type === 'sound' ? (
                <>
                  <label>음량 {Math.round((insp.volume ?? 1) * 100)}%
                    <input type="range" min="0" max="1" step="0.01" value={insp.volume ?? 1} disabled={locked} onChange={(e) => updateCueItem(inspIdx, { volume: Number(e.target.value) })} onPointerUp={(e) => e.currentTarget.blur()} />
                  </label>
                  {inspSound?.meta && ['fadeInSec', 'fadeOutSec'].map(field => (
                    <label key={field}>{field === 'fadeInSec' ? '페이드 인 (초, 음원 공통)' : '페이드 아웃 (초, 음원 공통)'}
                      <Commit type="number" min="0" step="0.1" value={inspSound.meta[field] ?? 0} disabled={locked} onCommit={(v) => onSoundPatch(inspSound.meta.id, { [field]: seconds(v, 30) })} />
                    </label>
                  ))}
                  {insp.audioType !== 'sfx' && (
                    <label className="row">반복 재생<input type="checkbox" checked={!!insp.loop} disabled={locked} onChange={(e) => { updateCueItem(inspIdx, { loop: e.target.checked }); e.target.blur(); }} /></label>
                  )}
                </>
              ) : (
                <>
                  <label>페이드 시간 (초)<Commit type="number" min="0.1" step="0.5" value={insp.seconds} disabled={locked} onCommit={(v) => updateCueItem(inspIdx, { seconds: Math.max(0.1, seconds(v)) })} /></label>
                  <label>대상
                    <select value={insp.target} disabled={locked} onChange={(e) => updateCueItem(inspIdx, { target: e.target.value })}>
                      <option value="bgm">배경음</option><option value="all">전체 음원</option>
                    </select>
                  </label>
                </>
              )}
              <label>시작 전 대기 (초)<Commit type="number" min="0" step="0.5" value={insp.preWaitSec || 0} disabled={locked} onCommit={(v) => updateCueItem(inspIdx, { preWaitSec: seconds(v) })} /></label>
              <label>다음 큐
                <select value={insp.continueMode} disabled={locked} onChange={(e) => updateCueItem(inspIdx, { continueMode: e.target.value })}>
                  {Object.entries(CONTINUE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              {!locked && <button className="sc-fire" onClick={() => fireCue(inspIdx)}>이 큐 바로 실행</button>}
            </>
          )}
          {insp && !locked && (
            <div className="sc-edit">
              <button onClick={() => { setSelectedId(insp.id); moveCue(inspIdx, -1); }}>위로</button>
              <button onClick={() => { setSelectedId(insp.id); moveCue(inspIdx, 1); }}>아래로</button>
              <button className="del" onClick={() => { if (window.confirm('이 큐를 삭제할까요?')) { removeCue(inspIdx); setSelectedId(null); } }}>삭제</button>
            </div>
          )}
          {locked && <p className="sc-dim">공연 모드: 설정이 잠겨 있습니다.</p>}
        </aside>
      </div>

      <div className="sc-bottom">
        <section className="sc-padarea">
          <div className="sc-banks" role="group" aria-label="효과음 뱅크">
            {['A', 'B'].map(b => <button key={b} onClick={() => switchSfxBank(b)} aria-pressed={sfxBank === b}>{b}</button>)}
          </div>
          <div className="sc-pads">
            {SFX_CODES.map(code => {
              const s = getSound(code);
              const has = !!s?.audioBuffer;
              return (
                <button
                  key={code} disabled={!has}
                  className={sfxPlayingCodes.has(code) ? 'on' : undefined}
                  style={{ '--c': has ? stripeOf(s.color) : '#4b4f55' }}
                  onPointerDown={(e) => { e.preventDefault(); onPad(code); }}
                  onClick={(e) => { if (e.detail === 0) onPad(code); }}
                >
                  <kbd>{code.slice(3)}</kbd><b>{has ? s.soundLabel : '비어 있음'}</b>
                </button>
              );
            })}
          </div>
        </section>
        <Mixer getBusVolumes={getBusVolumes} setBusVolume={setBusVolume} getBusLevel={getBusLevel} />
      </div>
    </div>
  );
}
