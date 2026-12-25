//! Случайные байты ОС: номера токенов, метка запуска. В игровые решения не попадают — там свои генераторы с сидом.

use maincraft_bridge::token::b64url_encode;

fn bytes<const N: usize>() -> [u8; N] {
    let mut out = [0; N];
    getrandom::fill(&mut out).expect("генератор случайных чисел ОС");
    out
}

/// N случайных байт строкой base64url.
pub fn b64url<const N: usize>() -> String {
    b64url_encode(&bytes::<N>())
}

/// Случайные шестнадцатеричные цифры.
pub fn hex(digits: usize) -> String {
    let raw = u128::from_ne_bytes(bytes::<16>());
    format!("{raw:032x}")[..digits.min(32)].to_string()
}

/// Случайное число от 0 до 1.
pub fn unit() -> f64 {
    (u64::from_ne_bytes(bytes::<8>()) >> 11) as f64 / (1_u64 << 53) as f64
}
