import express from 'express';
import cors from 'cors';

const app = express();
const PORT = 3001;

app.use(cors());

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

const ANDROID_UA = 'com.google.android.youtube/19.09.37 (Linux; U; Android 11) gzip';

function extractVideoId(url) {
  try {
    const parsed = new URL(url);

    if (parsed.hostname === 'youtu.be') {
      return parsed.pathname.slice(1).split('/')[0];
    }

    if (parsed.searchParams.has('v')) {
      return parsed.searchParams.get('v');
    }

    const match = parsed.pathname.match(/\/(embed|shorts|v)\/([^/?]+)/);
    if (match) return match[2];

    return null;
  } catch {
    return null;
  }
}

async function fetchPlayerData(videoId) {
  const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': ANDROID_UA,
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'ANDROID',
          clientVersion: '19.09.37',
          androidSdkVersion: 30,
          hl: 'fr',
          gl: 'FR',
        },
      },
      videoId,
    }),
  });

  if (!res.ok) throw new Error(`YouTube API returned status ${res.status}`);
  return res.json();
}

function pickBestTrack(tracks) {
  for (const lang of ['fr', 'en']) {
    const track = tracks.find((t) => t.languageCode === lang);
    if (track) return track;
  }
  return tracks[0];
}

function decodeEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

async function fetchTranscriptText(track) {
  const res = await fetch(track.baseUrl, {
    headers: { 'User-Agent': ANDROID_UA },
  });
  if (!res.ok) throw new Error(`Failed to fetch transcript: ${res.status}`);
  const xml = await res.text();

  if (!xml) throw new Error('Empty transcript response');

  // Format 3: <p> tags with <s> children
  const paragraphs = [...xml.matchAll(/<p [^>]*>(.*?)<\/p>/gs)];
  if (paragraphs.length > 0) {
    const texts = paragraphs.map((p) => {
      const segs = [...p[1].matchAll(/<s[^>]*>([^<]*)<\/s>/g)];
      return segs.length > 0 ? segs.map((s) => decodeEntities(s[1])).join('') : '';
    }).filter((t) => t.trim());
    return texts.join(' ').replace(/\n/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // Legacy format: <text> tags
  const textTags = [...xml.matchAll(/<text[^>]*>(.*?)<\/text>/gs)];
  if (textTags.length > 0) {
    return textTags.map((m) => decodeEntities(m[1])).join(' ').replace(/\s+/g, ' ').trim();
  }

  throw new Error('Could not parse transcript XML');
}

app.get('/api/transcript', async (req, res) => {
  const { url } = req.query;

  if (!url) {
    return res.status(400).json({ error: 'Missing "url" query parameter' });
  }

  const videoId = extractVideoId(url);
  if (!videoId) {
    return res.status(400).json({ error: 'Could not extract video ID from URL' });
  }

  try {
    const playerData = await fetchPlayerData(videoId);
    const title = playerData.videoDetails?.title || 'Unknown title';
    const captions = playerData.captions?.playerCaptionsTracklistRenderer?.captionTracks;

    if (!captions || captions.length === 0) {
      return res.status(404).json({ error: 'No subtitles available for this video' });
    }

    const track = pickBestTrack(captions);
    const transcript = await fetchTranscriptText(track);

    res.json({ title, transcript, videoId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
