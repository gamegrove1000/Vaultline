export const VIDEO_PROXY_MAX_BYTES = 300 * 1024 * 1024; // 300 MB

let ffmpegInstance = null;

export function shouldCreateVideoProxy(fileSizeBytes) {
  return typeof fileSizeBytes === 'number' && fileSizeBytes > 0 && fileSizeBytes < VIDEO_PROXY_MAX_BYTES;
}

export function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const secStr = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${secStr}`;
  }
  return `${mins}:${secStr}`;
}

/**
 * Extract a JPEG thumbnail frame and duration (seconds) from a video File in the browser.
 */
export function extractVideoThumbnailAndDuration(file) {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve({ thumbnailBlob: null, duration: null });
      return;
    }

    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    const url = URL.createObjectURL(file);
    let settled = false;

    const cleanup = () => {
      URL.revokeObjectURL(url);
      video.remove();
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    video.addEventListener('error', () => finish({ thumbnailBlob: null, duration: null }));

    video.addEventListener('loadeddata', () => {
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      const seekTime = duration && duration > 1 ? Math.min(1, duration / 2) : 0;
      if (seekTime > 0) {
        video.currentTime = seekTime;
      } else {
        captureFrame(duration);
      }
    });

    video.addEventListener('seeked', () => {
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      captureFrame(duration);
    });

    function captureFrame(duration) {
      try {
        const w = video.videoWidth || 320;
        const h = video.videoHeight || 240;
        const maxW = 480;
        const scale = w > maxW ? maxW / w : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => finish({ thumbnailBlob: blob, duration }),
          'image/jpeg',
          0.8
        );
      } catch {
        finish({ thumbnailBlob: null, duration });
      }
    }

    video.src = url;
  });
}

async function getFFmpeg() {
  if (ffmpegInstance) return ffmpegInstance;
  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  const ffmpeg = new FFmpeg();
  await ffmpeg.load();
  ffmpegInstance = ffmpeg;
  return ffmpegInstance;
}

/**
 * Create a 480p MP4 proxy video using ffmpeg.wasm when the video is under 300 MB.
 * Returns a Blob or null if >= 300 MB or transcoding is unavailable.
 */
export async function create480pProxy(file) {
  if (!shouldCreateVideoProxy(file.size)) return null;

  try {
    const [{ fetchFile }, ffmpeg] = await Promise.all([
      import('@ffmpeg/util'),
      getFFmpeg(),
    ]);

    const ext = (file.name.split('.').pop() || 'mp4').replace(/[^a-z0-9]/gi, '');
    const inputName = `in_${Date.now()}.${ext}`;
    const outputName = `out_${Date.now()}.mp4`;

    await ffmpeg.writeFile(inputName, await fetchFile(file));
    await ffmpeg.exec([
      '-i',
      inputName,
      '-vf',
      'scale=-2:480',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '28',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-movflags',
      '+faststart',
      outputName,
    ]);

    const data = await ffmpeg.readFile(outputName);
    await ffmpeg.deleteFile(inputName).catch(() => {});
    await ffmpeg.deleteFile(outputName).catch(() => {});

    return new Blob([data.buffer], { type: 'video/mp4' });
  } catch {
    return null;
  }
}
