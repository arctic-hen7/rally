//! Turns a recording from the composer into text, through the harness's transcription service.

use super::*;
use axum::body::Bytes;
use harness::{Clip, Transcriber};
use std::time::Duration;

/// The largest recording accepted, about an hour of 16 kHz mono PCM.
pub const LIMIT: usize = 128 * 1024 * 1024;

pub async fn transcribe(State(app): State<App>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let a = auth::actor(&app, &headers).await?;
    if a.scope.is_some() || a.job.is_some() {
        return Err(anyhow::anyhow!("Access denied").into());
    }
    let transcriber = app
        .harness
        .transcriber()
        .map_err(|why| anyhow::anyhow!("Dictation is unavailable because {}", why.0))?;
    let (rate, mut samples) = decode(&body)?;
    normalise(&mut samples);
    let mut text = String::new();
    for clip in split(&samples, rate, transcriber.max_clip()) {
        let wav = encode(clip, rate);
        let clip = || Clip {
            wav: &wav,
            preceding: &text,
        };
        let piece = match transcriber.transcribe(&app, clip()).await {
            Err(e) if e.retryable() => transcriber.transcribe(&app, clip()).await,
            result => result,
        }?;
        let piece = piece.trim();
        if !piece.is_empty() {
            if !text.is_empty() {
                text.push(' ');
            }
            text.push_str(piece);
        }
    }
    Ok(Json(json!({"text":text})).into_response())
}

/// Reads the sample rate and samples of a mono 16-bit PCM WAV.
fn decode(wav: &[u8]) -> Result<(u32, Vec<i16>)> {
    let invalid = || anyhow::anyhow!("Recordings must be mono 16-bit PCM WAV");
    if wav.len() < 12 || &wav[0..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return Err(invalid());
    }
    let mut rate = None;
    let mut chunks = &wav[12..];
    while chunks.len() >= 8 {
        let size = u32::from_le_bytes(chunks[4..8].try_into()?) as usize;
        let body = chunks.get(8..8 + size).ok_or_else(invalid)?;
        match &chunks[0..4] {
            b"fmt " => {
                let format = |at: usize| u16::from_le_bytes([body[at], body[at + 1]]);
                if body.len() < 16 || format(0) != 1 || format(2) != 1 || format(14) != 16 {
                    return Err(invalid());
                }
                rate = Some(u32::from_le_bytes(body[4..8].try_into()?));
            }
            b"data" => {
                let samples = body
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|&pair| i16::from_le_bytes(pair))
                    .collect();
                return Ok((rate.ok_or_else(invalid)?, samples));
            }
            _ => {}
        }
        // Chunks are word-aligned
        chunks = chunks.get(8 + size + (size & 1)..).unwrap_or_default();
    }
    Err(invalid())
}

fn encode(samples: &[i16], rate: u32) -> Vec<u8> {
    let data = (samples.len() * 2) as u32;
    let mut wav = Vec::with_capacity(44 + data as usize);
    wav.extend(b"RIFF");
    wav.extend((36 + data).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(rate.to_le_bytes());
    wav.extend((rate * 2).to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend(data.to_le_bytes());
    for sample in samples {
        wav.extend(sample.to_le_bytes());
    }
    wav
}

/// Lifts a quiet recording to a consistent speech level with one gain for the whole recording.
/// Loud recordings pass through, and the gain is capped so background noise isn't amplified.
fn normalise(samples: &mut [i16]) {
    const TARGET_RMS: f64 = 4129.0; // About -18 dBFS
    const MAX_GAIN: f64 = 8.0;
    const PEAK: f64 = 32440.0; // About -0.1 dBFS
    let peak = samples.iter().map(|s| s.unsigned_abs()).max().unwrap_or(0) as f64;
    let rms = (samples.iter().map(|&s| (s as f64).powi(2)).sum::<f64>()
        / samples.len().max(1) as f64)
        .sqrt();
    if peak == 0.0 || rms < 1.0 {
        return;
    }
    let gain = (TARGET_RMS / rms).min(MAX_GAIN).min(PEAK / peak);
    if gain <= 1.0 {
        return;
    }
    for sample in samples {
        *sample = (*sample as f64 * gain).clamp(i16::MIN as f64, i16::MAX as f64) as i16;
    }
}

/// Splits a recording into clips no longer than `max`, cutting in the quietest pause near each limit.
fn split(samples: &[i16], rate: u32, max: Duration) -> Vec<&[i16]> {
    let limit = (max.as_secs_f64() * rate as f64) as usize;
    // A pause between sentences lasts a few hundred milliseconds, unlike the gaps inside words
    let window = (rate as usize) * 3 / 10;
    let step = (rate as usize) / 20;
    let mut clips = vec![];
    let mut rest = samples;
    while rest.len() > limit {
        let energy = |at: usize| -> u64 {
            rest[at..at + window]
                .iter()
                .map(|&s| (s as i64 * s as i64) as u64)
                .sum()
        };
        let cut = (limit * 3 / 4..limit - window)
            .step_by(step)
            .min_by_key(|&at| energy(at))
            .map_or(limit, |at| at + window / 2);
        let (clip, tail) = rest.split_at(cut);
        clips.push(clip);
        rest = tail;
    }
    clips.push(rest);
    clips
}
