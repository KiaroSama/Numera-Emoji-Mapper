use super::{
    MetadataInteger, MetadataString, VideoInfo, error, float_text, fps, int_literal, known,
};
use crate::{codec_error::CodecError, codec_video_error::VideoError};

// CPython-style shortest float repr, used only when malformed metadata asks for str(number).
fn float_repr(value: f64) -> String {
    if value.is_nan() {
        return "nan".into();
    }
    if value == f64::INFINITY {
        return "inf".into();
    }
    if value == f64::NEG_INFINITY {
        return "-inf".into();
    }
    let mut buffer = ryu::Buffer::new();
    let short = buffer.format_finite(value);
    if let Some((mantissa, exponent)) = short.split_once('e') {
        let exponent = exponent.parse::<i32>().unwrap_or(0);
        if (-4..16).contains(&exponent) {
            let sign = if mantissa.starts_with('-') { "-" } else { "" };
            let mantissa = mantissa.trim_start_matches('-');
            let decimal = mantissa.find('.').unwrap_or(mantissa.len()) as i32 + exponent;
            let digits = mantissa.replace('.', "");
            return if decimal <= 0 {
                format!("{sign}0.{}{digits}", "0".repeat((-decimal) as usize))
            } else if decimal as usize >= digits.len() {
                format!(
                    "{sign}{digits}{}.0",
                    "0".repeat(decimal as usize - digits.len())
                )
            } else {
                format!(
                    "{sign}{}.{}",
                    &digits[..decimal as usize],
                    &digits[decimal as usize..]
                )
            };
        }
        return format!(
            "{}e{}{:02}",
            mantissa.strip_suffix(".0").unwrap_or(mantissa),
            if exponent >= 0 { "+" } else { "-" },
            exponent.unsigned_abs()
        );
    }
    if value != 0.0 && value.abs() < 0.0001 {
        let exponential = format!("{value:e}");
        if let Some((mantissa, exponent)) = exponential.split_once('e') {
            let exponent = exponent.parse::<i32>().unwrap_or(0);
            return format!("{}e-{:02}", mantissa, exponent.unsigned_abs());
        }
    }
    if short.contains('.') {
        short.into()
    } else {
        format!("{short}.0")
    }
}

/// Object keys retain insertion order, including repeated-key overwrite behavior.
#[derive(Clone, Debug, Default)]
struct MetadataObject(Vec<(String, Datum)>);
impl MetadataObject {
    fn new() -> Self {
        Self::default()
    }
    fn get(&self, key: &str) -> Option<&Datum> {
        self.0
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value)
    }
    fn insert(&mut self, key: String, value: Datum) {
        if let Some((_, existing)) = self.0.iter_mut().find(|(name, _)| *name == key) {
            *existing = value;
        } else {
            self.0.push((key, value));
        }
    }
    fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    fn keys(&self) -> impl Iterator<Item = &String> {
        self.0.iter().map(|(key, _)| key)
    }
    fn iter(&self) -> impl Iterator<Item = &(String, Datum)> {
        self.0.iter()
    }
}

#[derive(Clone, Debug)]
enum Datum {
    Null,
    Bool(bool),
    Number(String),
    String(MetadataString),
    Array(Vec<Datum>),
    Object(MetadataObject),
}
impl Datum {
    fn kind(&self) -> &'static str {
        match self {
            Self::Null => "NoneType",
            Self::Bool(_) => "bool",
            Self::Number(n) if n.parse::<MetadataInteger>().is_ok() => "int",
            Self::Number(_) => "float",
            Self::String(_) => "str",
            Self::Array(_) => "list",
            Self::Object(_) => "dict",
        }
    }
    fn truth(&self) -> bool {
        match self {
            Self::Null => false,
            Self::Bool(b) => *b,
            Self::Number(n) => float_text(n).is_some_and(|n| n != 0.0),
            Self::String(s) => !s.0.is_empty(),
            Self::Array(v) => !v.is_empty(),
            Self::Object(v) => !v.is_empty(),
        }
    }
    fn get(&self, key: &str, default: Datum) -> Result<Datum, CodecError> {
        match self {
            Self::Object(map) => Ok(map.get(key).cloned().unwrap_or(default)),
            _ => Err(error(
                "AttributeError",
                format!("'{}' object has no attribute 'get'", self.kind()),
            )),
        }
    }
    fn repr(&self) -> MetadataString {
        match self {
            Self::String(s) => MetadataString::from(s.repr().as_str()),
            _ => self.string(),
        }
    }
    fn string(&self) -> MetadataString {
        match self {
            Self::Null => MetadataString::from("None"),
            Self::Bool(true) => MetadataString::from("True"),
            Self::Bool(false) => MetadataString::from("False"),
            Self::String(s) => s.clone(),
            Self::Number(n) => {
                let text = if let Ok(integer) = MetadataInteger::parse(n) {
                    integer.to_string()
                } else {
                    float_repr(float_text(n).unwrap_or(f64::NAN))
                };
                MetadataString::from(text.as_str())
            }
            Self::Array(values) => MetadataString::from(
                format!(
                    "[{}]",
                    values
                        .iter()
                        .map(|v| v.repr().as_utf8().unwrap_or_default())
                        .collect::<Vec<_>>()
                        .join(", ")
                )
                .as_str(),
            ),
            Self::Object(values) => MetadataString::from(
                format!(
                    "{{{}}}",
                    values
                        .iter()
                        .map(|(k, v)| format!(
                            "{}: {}",
                            MetadataString::from(k.as_str()).repr(),
                            v.repr().as_utf8().unwrap_or_default()
                        ))
                        .collect::<Vec<_>>()
                        .join(", ")
                )
                .as_str(),
            ),
        }
    }
    fn integer(&self) -> Result<MetadataInteger, CodecError> {
        match self {
            Self::Bool(value) => Ok(MetadataInteger::from(i64::from(*value))),
            Self::String(s) => {
                let text = s.as_utf8().ok_or_else(|| {
                    error(
                        "ValueError",
                        format!("invalid literal for int() with base 10: {}", s.repr()),
                    )
                })?;
                MetadataInteger::parse(&text)
            }
            Self::Number(s) => {
                if let Ok(value) = MetadataInteger::parse(s) {
                    return Ok(value);
                }
                let n = float_text(s).ok_or_else(|| int_literal(s))?;
                if n.is_nan() {
                    return Err(error("ValueError", "cannot convert float NaN to integer"));
                }
                if n.is_infinite() {
                    return Err(error(
                        "OverflowError",
                        "cannot convert float infinity to integer",
                    ));
                }
                MetadataInteger::parse(&format!("{:.0}", n.trunc()))
            }
            _ => Err(error(
                "TypeError",
                format!(
                    "int() argument must be a string, a bytes-like object or a real number, not '{}'",
                    self.kind()
                ),
            )),
        }
    }
    fn float(&self) -> Result<f64, CodecError> {
        match self {
            Self::Bool(b) => Ok(u8::from(*b) as f64),
            Self::Number(n) => {
                let value = float_text(n)
                    .ok_or_else(|| error("OverflowError", "int too large to convert to float"))?;
                if value.is_infinite() && MetadataInteger::parse(n).is_ok() {
                    return Err(error("OverflowError", "int too large to convert to float"));
                }
                Ok(value)
            }
            Self::String(s) => s.as_utf8().and_then(|s| float_text(&s)).ok_or_else(|| {
                error(
                    "ValueError",
                    format!("could not convert string to float: {}", s.repr()),
                )
            }),
            _ => Err(error(
                "TypeError",
                format!(
                    "float() argument must be a string or a real number, not '{}'",
                    self.kind()
                ),
            )),
        }
    }
}

struct Parser {
    text: Vec<char>,
    position: usize,
    depth: usize,
}
impl Parser {
    fn fail(&self, message: &str) -> CodecError {
        let line = self.text[..self.position]
            .iter()
            .filter(|&&ch| ch == '\n')
            .count()
            + 1;
        let column = self.text[..self.position]
            .iter()
            .rposition(|&ch| ch == '\n')
            .map_or(self.position + 1, |index| self.position - index);
        error(
            "JSONDecodeError",
            format!(
                "{message}: line {line} column {column} (char {})",
                self.position
            ),
        )
    }
    fn peek(&self) -> Option<char> {
        self.text.get(self.position).copied()
    }
    fn whitespace(&mut self) {
        while self
            .peek()
            .is_some_and(|c| matches!(c, ' ' | '\t' | '\r' | '\n'))
        {
            self.position += 1;
        }
    }
    fn literal(&mut self, text: &str) -> bool {
        let size = text.chars().count();
        if self
            .text
            .get(self.position..self.position + size)
            .is_some_and(|chars| chars.iter().copied().eq(text.chars()))
        {
            self.position += size;
            true
        } else {
            false
        }
    }
    fn string(&mut self) -> Result<MetadataString, CodecError> {
        self.position += 1;
        let mut points = Vec::new();
        loop {
            let c = self
                .peek()
                .ok_or_else(|| self.fail("Unterminated string starting at"))?;
            self.position += 1;
            match c {
                '"' => break,
                '\\' => {
                    let c = self
                        .peek()
                        .ok_or_else(|| self.fail("Unterminated string starting at"))?;
                    self.position += 1;
                    points.push(match c {
                        '"' => 34,
                        '\\' => 92,
                        '/' => 47,
                        'b' => 8,
                        'f' => 12,
                        'n' => 10,
                        'r' => 13,
                        't' => 9,
                        'u' => {
                            let mut point = 0;
                            for _ in 0..4 {
                                let c = self
                                    .peek()
                                    .and_then(|ch| ch.to_digit(16))
                                    .ok_or_else(|| self.fail("Invalid \\uXXXX escape"))?;
                                point = point * 16 + c;
                                self.position += 1;
                            }
                            point
                        }
                        _ => return Err(self.fail("Invalid \\escape")),
                    });
                }
                c if (c as u32) < 32 => return Err(self.fail("Invalid control character at")),
                c => points.push(c as u32),
            }
        }
        let mut combined = Vec::new();
        let mut iter = points.into_iter().peekable();
        while let Some(point) = iter.next() {
            if (0xd800..=0xdbff).contains(&point)
                && iter
                    .peek()
                    .is_some_and(|next| (0xdc00..=0xdfff).contains(next))
            {
                let next = iter.next().unwrap();
                combined.push(0x10000 + ((point - 0xd800) << 10) + (next - 0xdc00));
            } else {
                combined.push(point);
            }
        }
        Ok(MetadataString(combined))
    }
    fn value(&mut self) -> Result<Datum, CodecError> {
        self.whitespace();
        self.depth += 1;
        if self.depth > 128 {
            return Err(error(
                "RecursionError",
                "maximum recursion depth exceeded while decoding a JSON object from a unicode string",
            ));
        }
        let value = match self.peek() {
            Some('"') => Datum::String(self.string()?),
            Some('{') => {
                self.position += 1;
                self.whitespace();
                let mut map = MetadataObject::new();
                if self.peek() == Some('}') {
                    self.position += 1;
                } else {
                    loop {
                        self.whitespace();
                        if self.peek() != Some('"') {
                            return Err(
                                self.fail("Expecting property name enclosed in double quotes")
                            );
                        }
                        let key = self.string()?.as_utf8().unwrap_or_default();
                        self.whitespace();
                        if self.peek() != Some(':') {
                            return Err(self.fail("Expecting ':' delimiter"));
                        }
                        self.position += 1;
                        map.insert(key, self.value()?);
                        self.whitespace();
                        match self.peek() {
                            Some('}') => {
                                self.position += 1;
                                break;
                            }
                            Some(',') => self.position += 1,
                            _ => return Err(self.fail("Expecting ',' delimiter")),
                        }
                    }
                }
                Datum::Object(map)
            }
            Some('[') => {
                self.position += 1;
                self.whitespace();
                let mut values = Vec::new();
                if self.peek() == Some(']') {
                    self.position += 1;
                } else {
                    loop {
                        values.push(self.value()?);
                        self.whitespace();
                        match self.peek() {
                            Some(']') => {
                                self.position += 1;
                                break;
                            }
                            Some(',') => self.position += 1,
                            _ => return Err(self.fail("Expecting ',' delimiter")),
                        }
                    }
                }
                Datum::Array(values)
            }
            _ if self.literal("null") => Datum::Null,
            _ if self.literal("true") => Datum::Bool(true),
            _ if self.literal("false") => Datum::Bool(false),
            _ if self.literal("NaN") => Datum::Number("NaN".into()),
            _ if self.literal("Infinity") => Datum::Number("Infinity".into()),
            _ if self.literal("-Infinity") => Datum::Number("-Infinity".into()),
            Some('-' | '0'..='9') => {
                let start = self.position;
                if self.peek() == Some('-') {
                    self.position += 1;
                }
                match self.peek() {
                    Some('0') => self.position += 1,
                    Some('1'..='9') => {
                        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                            self.position += 1;
                        }
                    }
                    _ => return Err(self.fail("Expecting value")),
                }
                if self.peek() == Some('.')
                    && self
                        .text
                        .get(self.position + 1)
                        .is_some_and(char::is_ascii_digit)
                {
                    self.position += 1;
                    while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                        self.position += 1;
                    }
                }
                if matches!(self.peek(), Some('e' | 'E')) {
                    let exponent = self.position;
                    self.position += 1;
                    if matches!(self.peek(), Some('+' | '-')) {
                        self.position += 1;
                    }
                    if !self.peek().is_some_and(|c| c.is_ascii_digit()) {
                        self.position = exponent;
                    } else {
                        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                            self.position += 1;
                        }
                    }
                }
                Datum::Number(self.text[start..self.position].iter().collect())
            }
            _ => return Err(self.fail("Expecting value")),
        };
        self.depth -= 1;
        Ok(value)
    }
}

pub(crate) fn parse_stdout(stdout: &[u8]) -> Result<VideoInfo, VideoError> {
    (||{
        let text=String::from_utf8_lossy(stdout);let mut parser=Parser{text:text.chars().collect(),position:0,depth:0};
        if parser.peek()==Some('\u{feff}'){return Err(parser.fail("Unexpected UTF-8 BOM (decode using utf-8-sig)"));}
        let data=parser.value()?;parser.whitespace();if parser.peek().is_some(){return Err(parser.fail("Extra data"));}
        let streams=data.get("streams",Datum::Null)?;
        let streams=if !streams.truth(){Vec::new()}else{match streams{Datum::Array(v)=>v,Datum::Object(map)=>map.keys().map(|s|Datum::String(MetadataString::from(s.as_str()))).collect(),Datum::String(s)=>s.0.into_iter().map(|c|Datum::String(MetadataString(vec![c]))).collect(),value=>return Err(error("TypeError",format!("'{}' object is not iterable",value.kind())))}};
        let mut video=Datum::Object(MetadataObject::new());
        for stream in &streams{if matches!(stream.get("codec_type",Datum::Null)?,Datum::String(ref s) if s.equals("video")){video=stream.clone();break;}}
        let mut has_audio=false;for stream in &streams{if matches!(stream.get("codec_type",Datum::Null)?,Datum::String(ref s) if s.equals("audio")){has_audio=true;break;}}
        let format=data.get("format",Datum::Object(MetadataObject::new()))?;
        let or_zero=|v:Datum|if v.truth(){v}else{Datum::Number("0".into())};
        let width=or_zero(video.get("width",Datum::Number("0".into()))?).integer()?;
        let height=or_zero(video.get("height",Datum::Number("0".into()))?).integer()?;
        let duration=or_zero(format.get("duration",Datum::Number("0".into()))?).float()?;
        let codec=video.get("codec_name",Datum::String(MetadataString::from("")))?.string();
        let rate=video.get("avg_frame_rate",Datum::String(MetadataString::from("0/1")))?.string();
        let container=format.get("format_name",Datum::String(MetadataString::from("")))?.string();
        Ok(VideoInfo{width,height,duration,codec,fps:fps(&rate),has_audio,container})
    })().map_err(known)
}
