/**
 * Y4DL.com Full Scraper — All 4 Tabs (Video, Audio, Subtitles, Thumbnail)
 * Credit: @DanuZz | MovaNest Tm
 * Zero dependencies — works on Node.js 18+ (native fetch).
 *
 * Verified REST endpoints:
 *   POST https://www.y4dl.com/wp-json/ytc/v1/info
 *   POST https://www.y4dl.com/wp-json/ytc/v1/convert
 *   POST https://www.y4dl.com/wp-json/ytc/v1/job
 *   POST https://www.y4dl.com/wp-json/ytc/v1/subtitle
 *   POST https://www.y4dl.com/wp-json/ytc/v1/thumb
 */

const CREDIT = '@DanuZz | MovaNest Tm';
const REST = 'https://www.y4dl.com/wp-json/ytc/v1/';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export const THUMB_SIZES = [
  { key: 'maxres', file: 'maxresdefault', label: 'HD', dimensions: '1280 × 720' },
  { key: 'sd', file: 'sddefault', label: 'SD', dimensions: '640 × 480' },
  { key: 'hq', file: 'hqdefault', label: 'HQ', dimensions: '480 × 360' },
  { key: 'mq', file: 'mqdefault', label: 'MQ', dimensions: '320 × 180' },
];

export const SUB_FORMATS = ['srt', 'vtt', 'txt'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 1 : 2)} ${units[i]}`;
}

async function y4dlPost(path, body, timeoutMs = 20000) {
  const res = await fetch(REST + path, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: 'https://www.y4dl.com',
      Referer: 'https://www.y4dl.com/',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Y4DL /${path} returned non-JSON (HTTP ${res.status}): ${text.slice(0, 160)}`);
  }

  if (!res.ok) {
    throw new Error(json?.message || json?.error || `Y4DL /${path} HTTP ${res.status}`);
  }
  return json;
}

async function convertAndPoll(url, { format, quality, node, maxWaitMs = 90000, onProgress }) {
  const targetNode = node ?? (await y4dlInfo(url)).node;
  const started = await y4dlPost('convert', {
    url,
    format,
    quality: String(quality),
    node: targetNode,
  });

  if (started.status === 'done' && started.download_url) {
    return {
      creator: CREDIT,
      status: started.status,
      filename: started.filename,
      sizeBytes: started.size,
      size: formatBytes(started.size),
      downloadUrl: started.download_url,
      delivery: started.delivery || null,
      node: started.node ?? targetNode,
    };
  }

  if (!started.job_id) {
    throw new Error(started.error || 'Y4DL did not return a job_id.');
  }

  const jobNode = started.node ?? targetNode;
  const deadline = Date.now() + maxWaitMs;

  while (Date.now() < deadline) {
    await sleep(2000);
    const job = await y4dlPost('job', { job: started.job_id, node: jobNode });
    if (typeof onProgress === 'function') onProgress(job.progress ?? 0, job.status);

    if (job.status === 'done' && job.download_url) {
      return {
        creator: CREDIT,
        status: job.status,
        jobId: job.job_id,
        filename: job.filename,
        sizeBytes: job.size,
        size: formatBytes(job.size),
        downloadUrl: job.download_url,
        delivery: job.delivery || null,
        node: jobNode,
      };
    }
    if (job.status === 'error' || job.error) {
      throw new Error(job.error || 'Y4DL conversion failed.');
    }
  }

  throw new Error('Y4DL conversion timed out while polling job.');
}

export async function y4dlInfo(url, lang = 'en') {
  const d = await y4dlPost('info', { url, l: lang });
  return {
    creator: CREDIT,
    id: d.id,
    title: d.title,
    channel: d.channel,
    duration: d.duration,
    thumbnail: d.thumbnail,
    tooLong: !!d.too_long,
    maxDuration: d.max_duration ?? null,
    node: d.node,
    video: (d.formats?.mp4 || []).map((f) => ({
      quality: String(f.quality),
      label: f.label,
      hd: !!f.hd,
      sizeBytes: f.size ?? null,
      size: formatBytes(f.size),
    })),
    audio: (d.formats?.audio || []).map((f) => ({
      format: f.format, 
      quality: String(f.quality),
      label: f.label,
      sizeBytes: f.size ?? null,
      size: formatBytes(f.size),
    })),
    subtitles: {
      manual: d.subtitles?.manual || [],
      auto: d.subtitles?.auto || [],
      formats: d.sub_formats || SUB_FORMATS,
    },
    thumbnails: THUMB_SIZES.map((t) => ({
      ...t,
      previewUrl: `https://i.ytimg.com/vi/${d.id}/${t.file}.jpg`,
    })),
  };
}

export async function y4dlVideo(url, { quality = '720', node, maxWaitMs = 90000, onProgress } = {}) {
  return convertAndPoll(url, { format: 'mp4', quality, node, maxWaitMs, onProgress });
}

export async function y4dlAudio(url, { format = 'mp3', quality = '128', node, maxWaitMs = 90000, onProgress } = {}) {
  return convertAndPoll(url, { format, quality, node, maxWaitMs, onProgress });
}

export async function y4dlSubtitle(url, { lang = 'en', kind = 'manual', format = 'srt', node } = {}) {
  const targetNode = node ?? (await y4dlInfo(url)).node;
  const d = await y4dlPost('subtitle', { url, lang, kind, format, node: targetNode });
  if (d.error) throw new Error(d.error);
  return {
    creator: CREDIT,
    status: d.status,
    lang,
    kind,
    format,
    filename: d.filename,
    sizeBytes: d.size,
    size: formatBytes(d.size),
    lines: d.lines ?? null,
    preview: d.preview || [],
    downloadUrl: d.download_url,
  };
}

export async function y4dlThumbnail(url, { size = 'hq', node } = {}) {
  const targetNode = node ?? (await y4dlInfo(url)).node;
  const d = await y4dlPost('thumb', { url, size, node: targetNode });
  if (d.error) throw new Error(d.error);
  return {
    creator: CREDIT,
    status: d.status,
    sizeKey: size,
    filename: d.filename,
    sizeBytes: d.size,
    size: formatBytes(d.size),
    downloadUrl: d.download_url,
  };
}

export async function y4dlAllThumbnails(url, node) {
  const targetNode = node ?? (await y4dlInfo(url)).node;
  const settled = await Promise.allSettled(
    THUMB_SIZES.map((t) => y4dlThumbnail(url, { size: t.key, node: targetNode }))
  );
  return {
    creator: CREDIT,
    thumbnails: settled.filter((r) => r.status === 'fulfilled').map((r) => r.value),
  };
}

// ======================= TEST CODE (ALL 4 TABS) =======================
const testUrl = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';

(async () => {
  try {
    console.log(`=== Y4DL Full Scraper by ${CREDIT} ===\n`);

    console.log('=== 1. INFO ===');
    const info = await y4dlInfo(testUrl);
    console.log({
      creator: info.creator,
      id: info.id,
      title: info.title,
      channel: info.channel,
      duration: info.duration,
      node: info.node,
      video: info.video,
      audio: info.audio,
      manualSubs: info.subtitles.manual.slice(0, 5),
      subFormats: info.subtitles.formats,
    });

    console.log('\n=== 2. VIDEO (MP4) ===');
    const bestMp4 = info.video[0]?.quality || '240';
    const mp4 = await y4dlVideo(testUrl, { quality: bestMp4, node: info.node });
    console.log(mp4);

    console.log('\n=== 3. AUDIO (MP3 128 kbps) ===');
    const mp3 = await y4dlAudio(testUrl, { format: 'mp3', quality: '128', node: info.node });
    console.log(mp3);

    console.log('\n=== 4. SUBTITLES (SRT) ===');
    const firstSub = info.subtitles.manual[0];
    if (firstSub) {
      const sub = await y4dlSubtitle(testUrl, {
        lang: firstSub.lang,
        kind: 'manual',
        format: 'srt',
        node: info.node,
      });
      console.log(sub);
    } else {
      console.log('No manual subtitles on this video.');
    }

    console.log('\n=== 5. THUMBNAIL (HQ) ===');
    const thumb = await y4dlThumbnail(testUrl, { size: 'hq', node: info.node });
    console.log(thumb);
  } catch (err) {
    console.error('ERROR:', err.message);
  }
})();
