//! JSON и числа так, как их видит JavaScript: модули на JS и на Rust должны давать одни и те же байты.
//!
//! - [`to_string`] — как `JSON.stringify`: число печатается как `Number.prototype.toString` (`100`, а не `100.0`;
//!   `1e+21`; `-0` → `0`), порядок ключей — порядок вставки (serde_json с `preserve_order`).
//! - [`number`] — `Number.prototype.toString` для конечных чисел (кратчайшая запись, что читается обратно тем же
//!   числом; правила выбора записи — ECMAScript, Number::toString).
//! - [`to_number`], [`to_int32`], [`truthy`], [`to_js_string`], [`round`] — приведения JS там, где модули на JS
//!   на них опираются (настройки из окружения, `|0`, `Math.round`, `String(x)`).

use serde::Serialize;
use serde_json::Value;
use std::io;

/// Форматтер serde_json, печатающий числа с плавающей точкой как JS.
pub struct JsFormatter;

impl serde_json::ser::Formatter for JsFormatter {
    fn write_f64<W: ?Sized + io::Write>(&mut self, w: &mut W, v: f64) -> io::Result<()> {
        w.write_all(number(v).as_bytes())
    }

    fn write_f32<W: ?Sized + io::Write>(&mut self, w: &mut W, v: f32) -> io::Result<()> {
        w.write_all(number(f64::from(v)).as_bytes())
    }
}

/// `JSON.stringify(v)` для того, что сериализуется serde (Value, структуры). NaN и бесконечности — `null`, как в JS.
pub fn to_string<T: Serialize + ?Sized>(v: &T) -> String {
    let mut out = Vec::with_capacity(128);
    let mut ser = serde_json::Serializer::with_formatter(&mut out, JsFormatter);
    v.serialize(&mut ser)
        .expect("сериализация JSON в память не падает");
    String::from_utf8(out).expect("serde_json пишет UTF-8")
}

/// Строка в кавычках, как `JSON.stringify(s)`.
pub fn quote(s: &str) -> String {
    to_string(s)
}

/// `Number.prototype.toString()` для любого f64 (NaN, Infinity, -Infinity — их строки, как в JS).
///
/// ECMAScript (Number::toString): наименьшее число цифр k, при котором запись читается обратно тем же числом; из
/// таких записей — ближайшая к точному значению, при точной «ничьей» — с чётной последней цифрой. Кратчайшую длину
/// даёт форматтер Rust (`{:e}`), но в «ничьей» он берёт большую цифру — её здесь и разрешаем по правилу JS.
pub fn number(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x == 0.0 {
        return "0".into(); // и -0
    }
    if x.is_infinite() {
        return if x > 0.0 {
            "Infinity".into()
        } else {
            "-Infinity".into()
        };
    }
    let (digits, n) = shortest_digits(x.abs());
    let k = digits.len() as i32;
    let mut out = String::with_capacity(k as usize + 8);
    if x < 0.0 {
        out.push('-');
    }
    if k <= n && n <= 21 {
        out.push_str(&digits);
        for _ in 0..(n - k) {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        out.push_str(&digits[..n as usize]);
        out.push('.');
        out.push_str(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..(-n) {
            out.push('0');
        }
        out.push_str(&digits);
    } else {
        let e = n - 1;
        out.push_str(&digits[..1]);
        if k > 1 {
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        out.push(if e >= 0 { '+' } else { '-' });
        out.push_str(&e.abs().to_string());
    }
    out
}

/// Цифры d1…dk без хвостовых нулей и n, где x = 0.d1…dk × 10^n (x > 0, конечное).
fn shortest_digits(ax: f64) -> (String, i32) {
    // кратчайшая длина и кандидат от форматтера Rust: «d.ddde±p»
    let s = format!("{ax:e}");
    let (mant, exp) = s.split_once('e').expect("экспонента в записи {:e}");
    let exp: i32 = exp.parse().expect("целая экспонента");
    let digits: String = mant.chars().filter(char::is_ascii_digit).collect();
    let k = digits.len() as i32;
    let d: u64 = digits.parse().expect("не больше 17 цифр");
    let scale = exp - (k - 1); // x ≈ d × 10^scale
    let round_trips = |m: u64| format!("{m}e{scale}").parse::<f64>().ok() == Some(ax);
    // соседи по последней цифре тоже читаются обратно — значит, нужен выбор ближайшего (и чётного при «ничьей»)
    let near = (d > 0 && round_trips(d - 1)) || round_trips(d + 1);
    let (mut m, mut sc) = (d, scale);
    if near {
        // точное десятичное разложение (у f64 не больше 767 значащих цифр)
        let e = format!("{ax:.800e}");
        let (em, ee) = e.split_once('e').expect("экспонента");
        let ee: i32 = ee.parse().expect("целая экспонента");
        let all: Vec<u8> = em.bytes().filter(u8::is_ascii_digit).collect();
        let ku = k as usize;
        let low: u64 = all[..ku]
            .iter()
            .fold(0u64, |a, b| a * 10 + u64::from(b - b'0'));
        let rest = &all[ku..];
        let s2 = ee - (k - 1);
        let rt = |m: u64| format!("{m}e{s2}").parse::<f64>().ok() == Some(ax);
        let (lo_ok, hi_ok) = (rt(low), rt(low + 1));
        let pick = match (lo_ok, hi_ok) {
            (true, false) => Some(low),
            (false, true) => Some(low + 1),
            (true, true) => {
                let first = rest.first().copied().unwrap_or(b'0');
                let tail = rest.iter().skip(1).any(|c| *c != b'0');
                // больше половины — вверх; ровно половина («ничья») — к чётной цифре
                let up = first > b'5' || (first == b'5' && (tail || low % 2 == 1));
                Some(if up { low + 1 } else { low })
            }
            (false, false) => None,
        };
        if let Some(p) = pick {
            m = p;
            sc = s2;
        }
    }
    let mut digits = m.to_string();
    while digits.len() > 1 && digits.ends_with('0') {
        digits.pop();
        sc += 1;
    }
    let n = digits.len() as i32 + sc;
    (digits, n)
}

/// `JSON.parse`: разбор serde_json, затем целые за пределами 2^53 — как в JS, числом f64.
pub fn parse(text: &str) -> serde_json::Result<Value> {
    let mut v: Value = serde_json::from_str(text)?;
    js_numbers(&mut v);
    Ok(v)
}

const MAX_SAFE: u64 = 9_007_199_254_740_992;

fn js_numbers(v: &mut Value) {
    match v {
        Value::Number(n) => {
            let big = match (n.as_u64(), n.as_i64()) {
                (Some(u), _) => (u > MAX_SAFE).then_some(u as f64),
                (None, Some(i)) => (i.unsigned_abs() > MAX_SAFE).then_some(i as f64),
                _ => None,
            };
            if let Some(f) = big.and_then(serde_json::Number::from_f64) {
                *n = f;
            }
        }
        Value::Array(a) => a.iter_mut().for_each(js_numbers),
        Value::Object(m) => m.values_mut().for_each(js_numbers),
        _ => {}
    }
}

/// Число для JSON: целое в пределах 2^53 — без дробной части, иное — f64 (NaN и бесконечности сериализуются в null).
pub fn num(x: f64) -> Value {
    if x.is_finite() && x.fract() == 0.0 && x.abs() < 9_007_199_254_740_992.0 {
        if x == 0.0 {
            return Value::from(0);
        }
        return Value::from(x as i64);
    }
    serde_json::Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// `Math.round`: ближайшее целое, половина — в сторону +∞.
pub fn round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = x.floor();
    let r = if x - f >= 0.5 { f + 1.0 } else { f };
    // знак нуля как в JS: Math.round(-0.4) = -0
    if r == 0.0 && x.is_sign_negative() {
        -0.0
    } else {
        r
    }
}

/// ToInt32 (`x | 0`).
pub fn to_int32(x: f64) -> i32 {
    if !x.is_finite() || x == 0.0 {
        return 0;
    }
    let t = x.trunc();
    let m = t.rem_euclid(4_294_967_296.0);
    let u = m as u64 as u32;
    u as i32
}

/// Истинность значения в JS (`Boolean(v)`).
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(true),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `String(v)` для значения JSON.
pub fn to_js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.as_f64().map(number).unwrap_or_else(|| n.to_string()),
        Value::String(s) => s.clone(),
        Value::Array(a) => a
            .iter()
            .map(|x| match x {
                Value::Null => String::new(),
                other => to_js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `Number(v)` для значения JSON.
pub fn to_number(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => string_to_number(s),
        Value::Array(a) => match a.len() {
            0 => 0.0,
            1 => string_to_number(&to_js_string(&a[0])),
            _ => f64::NAN,
        },
        Value::Object(_) => f64::NAN,
    }
}

/// Пробелы, которые `Number("…")` отбрасывает по краям (WhiteSpace и LineTerminator ECMAScript).
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}' | '\u{a}' | '\u{b}' | '\u{c}' | '\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

/// `Number(str)` (StringToNumber): пустая строка — 0, иначе десятичная запись, Infinity или 0x/0o/0b; прочее — NaN.
pub fn string_to_number(s: &str) -> f64 {
    let t = s.trim_matches(js_space);
    if t.is_empty() {
        return 0.0;
    }
    let radix = |p: &str, r: u32| -> f64 {
        if p.is_empty() || !p.chars().all(|c| c.is_digit(r)) {
            return f64::NAN;
        }
        // как в JS: значение в f64 по цифрам (точность — как у разбора больших целых в V8)
        let mut v = 0.0f64;
        for c in p.chars() {
            v = v * f64::from(r) + f64::from(c.to_digit(r).unwrap_or(0));
        }
        v
    };
    let lower = t.get(..2).map(str::to_ascii_lowercase);
    match lower.as_deref() {
        Some("0x") => return radix(&t[2..], 16),
        Some("0o") => return radix(&t[2..], 8),
        Some("0b") => return radix(&t[2..], 2),
        _ => {}
    }
    let (sign, body) = match t.as_bytes()[0] {
        b'+' => (1.0, &t[1..]),
        b'-' => (-1.0, &t[1..]),
        _ => (1.0, t),
    };
    if body == "Infinity" {
        return sign * f64::INFINITY;
    }
    if !decimal_literal(body) {
        return f64::NAN;
    }
    body.parse::<f64>().map(|v| sign * v).unwrap_or(f64::NAN)
}

/// StrUnsignedDecimalLiteral: цифры[.цифры] | .цифры, затем необязательная экспонента.
fn decimal_literal(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    let int_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_digits = i - int_start;
    let mut frac_digits = 0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let f = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        frac_digits = i - f;
    }
    if int_digits == 0 && frac_digits == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let e = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == e {
            return false;
        }
    }
    i == b.len()
}

/// `Number.isInteger(v)`: число без дробной части (и конечное).
pub fn as_integer(v: &Value) -> Option<f64> {
    let x = v.as_f64()?;
    (x.is_finite() && x.fract() == 0.0).then_some(x)
}

/// `Number.prototype.toString(36)` для неотрицательного целого (метки запуска, номера сессий).
pub fn base36(mut n: u64) -> String {
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        let d = (n % 36) as u8;
        out.push(if d < 10 { b'0' + d } else { b'a' + d - 10 });
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).expect("ASCII")
}

/// Длина строки в единицах UTF-16 (`s.length` в JS).
pub fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// Первые `n` единиц UTF-16 строки (`s.slice(0, n)`); суррогатная пара целиком или никак.
pub fn utf16_prefix(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        if units + c.len_utf16() > n {
            return &s[..i];
        }
        units += c.len_utf16();
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_like_js() {
        let cases: &[(f64, &str)] = &[
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (100.0, "100"),
            (-12.5, "-12.5"),
            (0.1, "0.1"),
            (1e21, "1e+21"),
            (1e20, "100000000000000000000"),
            (123456789012345680000.0, "123456789012345680000"),
            (1.5e-7, "1.5e-7"),
            (0.000001, "0.000001"),
            (1e-7, "1e-7"),
            (5e-324, "5e-324"),
            (1.7976931348623157e308, "1.7976931348623157e+308"),
            (0.30000000000000004, "0.30000000000000004"),
            (2.0f64.powi(53), "9007199254740992"),
            (-1e-7, "-1e-7"),
            (123e-20, "1.23e-18"),
            (f64::from_bits(0xc2d1_2eb2_6219_0be8), "-75569035764783.62"), // точная «ничья»: чётная цифра, как в V8
            (1e23, "1e+23"),
        ];
        for (x, want) in cases {
            assert_eq!(number(*x), *want, "{x:e}");
        }
        assert_eq!(number(f64::NAN), "NaN");
        assert_eq!(number(f64::NEG_INFINITY), "-Infinity");
    }

    #[test]
    fn stringify_like_js() {
        let v = json!({"b": 1.0, "a": [0.5, -0.0, 1e21, "ж\"\n\u{1}"], "c": null, "d": true});
        assert_eq!(
            to_string(&v),
            r#"{"b":1,"a":[0.5,0,1e+21,"ж\"\n\u0001"],"c":null,"d":true}"#
        );
        assert_eq!(to_string(&f64::NAN), "null");
        assert_eq!(
            to_string(&parse("[9007199254740993, -9007199254740993, 12]").unwrap()),
            "[9007199254740992,-9007199254740992,12]"
        );
    }

    #[test]
    fn coercions_like_js() {
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(0.49999999999999994), 0.0);
        assert!(round(-0.4).is_sign_negative());
        assert_eq!(to_int32(4_294_967_297.0), 1);
        assert_eq!(to_int32(-1.9), -1);
        assert_eq!(to_int32(2_147_483_648.0), -2_147_483_648);
        assert_eq!(string_to_number(" 12 "), 12.0);
        assert_eq!(string_to_number(""), 0.0);
        assert_eq!(string_to_number("0x1F"), 31.0);
        assert_eq!(string_to_number("1e3"), 1000.0);
        assert_eq!(string_to_number(".5"), 0.5);
        assert_eq!(string_to_number("5."), 5.0);
        assert!(string_to_number("12px").is_nan());
        assert!(string_to_number("inf").is_nan());
        assert!(string_to_number("-0x10").is_nan());
        assert_eq!(string_to_number("-Infinity"), f64::NEG_INFINITY);
        assert_eq!(to_js_string(&json!([1, null, "a", [2, 3]])), "1,,a,2,3");
        assert_eq!(to_js_string(&json!({"a": 1})), "[object Object]");
        assert!(
            !truthy(&json!(0)) && !truthy(&json!("")) && truthy(&json!([])) && truthy(&json!("0"))
        );
        assert_eq!(base36(1_000_000), "lfls");
        assert_eq!(utf16_len("ж😀"), 3);
        assert_eq!(utf16_prefix("ab😀c", 3), "ab");
    }
}
