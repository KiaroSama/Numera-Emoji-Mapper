//! Native FFprobe metadata with lossless integers, nonfinite floats and Unicode code points.
use crate::codec_error::CodecError;
use crate::codec_video_error::VideoError;
use serde_json::Value;
use std::fmt;

#[path = "codec_video_probe_json.rs"]
mod json;
pub(crate) use json::parse_stdout;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MetadataInteger(String);
impl MetadataInteger {
    pub fn parse(text: &str) -> Result<Self, CodecError> {
        let original = text;
        let text = text.trim();
        let (negative, digits) = match text.strip_prefix('-') {
            Some(digits) => (true, digits),
            None => (false, text.strip_prefix('+').unwrap_or(text)),
        };
        let mut result = String::new();
        let mut previous_digit = false;
        for ch in digits.chars() {
            if ch == '_' && previous_digit {
                previous_digit = false;
                continue;
            }
            let Some(digit) = decimal_digit(ch) else {
                return Err(int_literal(original));
            };
            result.push(char::from(b'0' + digit));
            previous_digit = true;
        }
        if !previous_digit {
            return Err(int_literal(original));
        }
        let result = result.trim_start_matches('0');
        Ok(Self(if result.is_empty() {
            "0".into()
        } else if negative {
            format!("-{result}")
        } else {
            result.into()
        }))
    }
    pub fn equals(&self, number: i64) -> bool {
        self.0 == number.to_string()
    }
    pub fn greater_than_u64(&self, number: u64) -> bool {
        if self.0.starts_with('-') {
            return false;
        }
        let other = number.to_string();
        self.0.len() > other.len() || (self.0.len() == other.len() && self.0 > other)
    }
}
impl From<u64> for MetadataInteger {
    fn from(value: u64) -> Self {
        Self(value.to_string())
    }
}
impl From<i64> for MetadataInteger {
    fn from(value: i64) -> Self {
        Self(value.to_string())
    }
}
impl fmt::Display for MetadataInteger {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Python strings may contain isolated surrogate code points; Rust UTF-8 strings cannot.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MetadataString(Vec<u32>);
impl From<&str> for MetadataString {
    fn from(value: &str) -> Self {
        Self(value.chars().map(u32::from).collect())
    }
}
impl MetadataString {
    pub fn as_utf8(&self) -> Option<String> {
        self.0.iter().map(|&point| char::from_u32(point)).collect()
    }
    pub fn equals(&self, value: &str) -> bool {
        self.0.iter().copied().eq(value.chars().map(u32::from))
    }
    pub fn contains_component(&self, value: &str) -> bool {
        self.0
            .split(|&point| point == 44)
            .any(|part| part.iter().copied().eq(value.chars().map(u32::from)))
    }
    pub fn repr(&self) -> String {
        let quote = if self.0.contains(&39) && !self.0.contains(&34) {
            '"'
        } else {
            '\''
        };
        let mut out = String::from(quote);
        for &point in &self.0 {
            match point {
                9 => out.push_str("\\t"),
                10 => out.push_str("\\n"),
                13 => out.push_str("\\r"),
                92 => out.push_str("\\\\"),
                point if point == quote as u32 => {
                    out.push('\\');
                    out.push(quote);
                }
                0..=31 | 127 => out.push_str(&format!("\\x{point:02x}")),
                0xd800..=0xdfff => out.push_str(&format!("\\u{point:04x}")),
                point => out.push(char::from_u32(point).unwrap_or('\u{fffd}')),
            }
        }
        out.push(quote);
        out
    }
}

#[derive(Debug)]
pub struct VideoInfo {
    pub width: MetadataInteger,
    pub height: MetadataInteger,
    pub duration: f64,
    pub codec: MetadataString,
    pub fps: f64,
    pub has_audio: bool,
    pub container: MetadataString,
}

fn error(kind: &str, message: impl Into<String>) -> CodecError {
    CodecError {
        kind: kind.into(),
        message: message.into(),
        handled: matches!(
            kind,
            "ValueError" | "JSONDecodeError" | "OSError" | "RuntimeError"
        ),
    }
}
fn int_literal(value: &str) -> CodecError {
    error(
        "ValueError",
        format!(
            "invalid literal for int() with base 10: {}",
            MetadataString::from(value).repr()
        ),
    )
}
pub(crate) fn known(error: CodecError) -> VideoError {
    VideoError {
        error,
        caught_by_exception: true,
    }
}

// Decimal digit blocks from Unicode Nd. FFprobe emits ASCII; these also preserve source coercion.
fn decimal_digit(ch: char) -> Option<u8> {
    let point = ch as u32;
    const STARTS: &[u32] = &[
        0x30, 0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66,
        0xde6, 0xe50, 0xed0, 0xf20, 0x1040, 0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90,
        0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50, 0xabf0,
        0xff10, 0x104a0, 0x10d30, 0x11066, 0x110f0, 0x11136, 0x111d0, 0x112f0, 0x11450, 0x114d0,
        0x11650, 0x116c0, 0x11730, 0x118e0, 0x11950, 0x11c50, 0x11d50, 0x11da0, 0x16a60, 0x16ac0,
        0x16b50, 0x1d7ce, 0x1d7d8, 0x1d7e2, 0x1d7ec, 0x1d7f6, 0x1e140, 0x1e2f0, 0x1e4f0, 0x1e950,
    ];
    STARTS
        .iter()
        .find_map(|&start| (point >= start && point < start + 10).then(|| (point - start) as u8))
}

pub(crate) fn float_text(text: &str) -> Option<f64> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let mut normalized = String::new();
    let chars: Vec<_> = text.chars().collect();
    for (index, &ch) in chars.iter().enumerate() {
        if ch == '_' {
            if index == 0
                || index + 1 == chars.len()
                || decimal_digit(chars[index - 1]).is_none()
                || decimal_digit(chars[index + 1]).is_none()
            {
                return None;
            }
        } else if let Some(digit) = decimal_digit(ch) {
            normalized.push(char::from(b'0' + digit));
        } else {
            normalized.push(ch);
        }
    }
    match normalized.to_ascii_lowercase().as_str() {
        "nan" | "+nan" => Some(f64::NAN),
        "-nan" => Some(-f64::NAN),
        "inf" | "+inf" | "infinity" | "+infinity" => Some(f64::INFINITY),
        "-inf" | "-infinity" => Some(f64::NEG_INFINITY),
        _ => normalized.parse().ok(),
    }
}

fn fps(text: &MetadataString) -> f64 {
    let Some(text) = text.as_utf8() else {
        return 0.0;
    };
    let (numerator, denominator) = text.split_once('/').unwrap_or((&text, "1"));
    let denominator = if denominator.is_empty() {
        "1"
    } else {
        denominator
    };
    match (float_text(numerator), float_text(denominator)) {
        (Some(_), Some(0.0)) => 0.0,
        (Some(numerator), Some(denominator)) => numerator / denominator,
        _ => 0.0,
    }
}

impl std::str::FromStr for MetadataInteger {
    type Err = CodecError;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}

impl VideoInfo {
    pub fn from_stdout(stdout: &[u8]) -> Result<Self, CodecError> {
        parse_stdout(stdout).map_err(|error| error.error)
    }
    pub fn to_value(&self) -> Result<Value, CodecError> {
        let unrepresentable =
            || CodecError::unverified("video metadata cannot be represented losslessly as JSON");
        if !self.duration.is_finite() || !self.fps.is_finite() {
            return Err(unrepresentable());
        }
        Ok(
            serde_json::json!({"width":Value::Number(self.width.0.parse().map_err(|_|unrepresentable())?),"height":Value::Number(self.height.0.parse().map_err(|_|unrepresentable())?),"duration":self.duration,"codec":self.codec.as_utf8().ok_or_else(unrepresentable)?,"fps":self.fps,"has_audio":self.has_audio,"container":self.container.as_utf8().ok_or_else(unrepresentable)?}),
        )
    }
    pub(crate) fn alpha_decoder(&self) -> Result<Option<&'static str>, VideoError> {
        if self.codec.0.is_empty() {
            return Ok(None);
        }
        Ok(Some(
            match self.codec.as_utf8().map(|s| s.to_lowercase()).as_deref() {
                Some("vp9") => "libvpx-vp9",
                Some("vp8") => "libvpx",
                _ => "",
            },
        ))
    }
}
