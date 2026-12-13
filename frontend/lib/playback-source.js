import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { assetUrl, fetchMediaStreamUrlDetailed, isPrivateMediaPath } from './api';

/**
 * L103 播放源弹性解析。
 *
 * 档位列表成功但选中档的凭证或媒体流不可用时，按固定顺序尝试：
 *   选中档 → 其余可用档（高度降序）→ 原始媒体 → 原始直链兜底
 * 每一次推进都由「凭证失败」或「播放器 media error」驱动，候选数量有限，
 * 不会在没有可用媒体时反复发请求；授权拒绝（401/403）直接落到原地址兜底，
 * 保持既有播放策略（服务端仍会拒绝未授权媒体）。
 */

export const PLAYBACK_STATUS = {
  idle: 'idle',
  resolving: 'resolving',
  ready: 'ready',
  exhausted: 'exhausted',
};

/** 构建有序候选：首选地址优先，其余档位按高度降序，最后原始媒体与直链兜底。 */
export function buildPlaybackCandidates({ renditions = [], preferredUrl = '', videoUrl = '' } = {}) {
  const list = [];
  const seen = new Set();
  const push = (kind, name, rawUrl) => {
    const url = String(rawUrl || '').trim();
    if (!url || seen.has(url)) return;
    seen.add(url);
    list.push({ kind, name: String(name || ''), url });
  };

  const items = (Array.isArray(renditions) ? renditions : []).filter((item) => item && item.url);
  const preferred = String(preferredUrl || '').trim();
  if (preferred) {
    const hit = items.find((item) => item.url === preferred);
    push('rendition', hit ? hit.name : 'preferred', preferred);
  }
  const rest = items
    .filter((item) => item.url !== preferred)
    .sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0));
  for (const item of rest) push('rendition', item.name, item.url);

  const original = String(videoUrl || '').trim();
  if (original) push('original', 'original', original);
  // 与既有策略一致：私有媒体无凭证时仍尝试一次直链，由服务端 403 拒绝
  if (original && isPrivateMediaPath(original)) push('direct', 'direct', original);
  return list;
}

/**
 * @param {object} input
 * @param {string} input.videoId 短剧 id（切集重置解析状态）
 * @param {string} input.videoUrl 原始媒体地址（最终回退目标）
 * @param {boolean} input.locked 锁定/未授权时不发起任何媒体请求
 * @param {Array} input.renditions 已发布档位列表
 * @param {string} input.preferredUrl 当前选中档地址（用户切档即改选）
 */
export function usePlaybackSource({
  videoId = '',
  videoUrl = '',
  locked = false,
  renditions = [],
  preferredUrl = '',
}) {
  const [src, setSrc] = useState('');
  const [status, setStatus] = useState(PLAYBACK_STATUS.idle);
  const [attempts, setAttempts] = useState(0);
  const [activeName, setActiveName] = useState('');
  const [tick, setTick] = useState(0);

  const candidates = useMemo(
    () => buildPlaybackCandidates({ renditions, preferredUrl, videoUrl }),
    [renditions, preferredUrl, videoUrl]
  );
  const candidatesRef = useRef(candidates);
  candidatesRef.current = candidates;

  const indexRef = useRef(0);
  const cacheRef = useRef(new Map());
  const seqRef = useRef(0);
  const selectionKeyRef = useRef('');

  const selectionKey = `${videoId}|${preferredUrl}`;
  useEffect(() => {
    if (selectionKeyRef.current === selectionKey) return undefined;
    selectionKeyRef.current = selectionKey;
    indexRef.current = 0;
    cacheRef.current = new Map();
    setSrc('');
    setStatus(PLAYBACK_STATUS.idle);
    setAttempts(0);
    setActiveName('');
    return undefined;
  }, [selectionKey]);

  useEffect(() => {
    const seq = ++seqRef.current;
    // 锁定/未加载完成时保持静默：付费墙或加载态已有独立反馈，不冒充播放故障
    if (locked || !videoId || !candidates.length) {
      setSrc('');
      setStatus(PLAYBACK_STATUS.idle);
      return undefined;
    }
    let cancelled = false;

    const resolveFrom = async (startIndex) => {
      const list = candidatesRef.current;
      for (let i = startIndex; i < list.length; i += 1) {
        if (cancelled || seq !== seqRef.current) return;
        indexRef.current = i;
        setAttempts(i + 1);
        const candidate = list[i];
        let next = '';
        if (!isPrivateMediaPath(candidate.url)) {
          next = assetUrl(candidate.url);
        } else if (cacheRef.current.has(candidate.url)) {
          next = cacheRef.current.get(candidate.url) || '';
        } else {
          let result;
          try {
            result = await fetchMediaStreamUrlDetailed(candidate.url);
          } catch (e) {
            result = { ok: false, url: '', denied: false, reason: 'network' };
          }
          if (cancelled || seq !== seqRef.current) return;
          if (result.ok) {
            cacheRef.current.set(candidate.url, result.url);
            next = result.url;
          } else {
            cacheRef.current.set(candidate.url, '');
            if (result.denied) {
              // 授权拒绝：不再逐个尝试其它档位的凭证，直接走原地址兜底
              const directIndex = list.findIndex((item) => item.kind === 'direct');
              if (directIndex >= 0 && directIndex > i) {
                indexRef.current = directIndex;
                setAttempts(directIndex + 1);
                setSrc(assetUrl(list[directIndex].url));
                setActiveName(list[directIndex].name);
                setStatus(PLAYBACK_STATUS.ready);
                return;
              }
              setSrc('');
              setActiveName('');
              setStatus(PLAYBACK_STATUS.exhausted);
              return;
            }
          }
        }
        if (cancelled || seq !== seqRef.current) return;
        if (next) {
          setSrc(next);
          setActiveName(candidate.name);
          setStatus(PLAYBACK_STATUS.ready);
          return;
        }
      }
      if (!cancelled && seq === seqRef.current) {
        setSrc('');
        setActiveName('');
        setStatus(PLAYBACK_STATUS.exhausted);
      }
    };

    resolveFrom(indexRef.current);
    return () => {
      cancelled = true;
    };
  }, [candidates, locked, videoId, tick]);

  /** 播放器 media error：有界前进到下一个候选；返回是否还有候选。 */
  const handleMediaError = useCallback(() => {
    if (status !== PLAYBACK_STATUS.ready) return false;
    const list = candidatesRef.current;
    const nextIndex = indexRef.current + 1;
    if (nextIndex >= list.length) {
      setSrc('');
      setStatus(PLAYBACK_STATUS.exhausted);
      return false;
    }
    indexRef.current = nextIndex;
    setSrc('');
    setStatus(PLAYBACK_STATUS.resolving);
    setTick((value) => value + 1);
    return true;
  }, [status]);

  const retry = useCallback(() => {
    indexRef.current = 0;
    cacheRef.current.clear();
    setStatus(PLAYBACK_STATUS.resolving);
    setTick((value) => value + 1);
  }, []);

  const ready = !locked && selectionKeyRef.current === selectionKey;
  return { src: ready ? src : '', status, attempts, activeName, handleMediaError, retry };
}
