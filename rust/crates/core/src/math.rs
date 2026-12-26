//! Числа как в V8: `Math.exp`, `sin`, `cos`, `atan2`, `hypot`, `round`, `min`, `max` и `Number.prototype.toFixed`.
//! Функции системной libm расходятся с ними в последнем бите, а решения должны совпадать на Node и на Rust.
//!
//! `exp`, `sin`, `cos`, `atan` и `atan2` — перевод fdlibm в том виде, в каком она лежит в V8 (`src/base/ieee754.cc`);
//! порядок действий и константы те же, иначе поедет последний бит. Уведомление fdlibm:
//!
//! ```text
//! Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
//!
//! Developed at SunSoft, a Sun Microsystems, Inc. business.
//! Permission to use, copy, modify, and distribute this software is freely granted,
//! provided that this notice is preserved.
//! ```
//!
//! Chromium (в отличие от Node 22) берёт синус и косинус из другой библиотеки: приложение на Electron может разойтись с
//! сервером в последнем бите угла и на JavaScript, без всякого Rust.

#![allow(
    clippy::excessive_precision,
    reason = "константы fdlibm — как в исходнике"
)]

/// Старшие 32 бита числа: знак, порядок и начало мантиссы.
fn high(x: f64) -> u32 {
    (x.to_bits() >> 32) as u32
}

/// То же без знака.
fn high_abs(x: f64) -> u32 {
    high(x) & 0x7fff_ffff
}

/// Число с нулевыми младшими 32 битами.
fn from_high(word: u32) -> f64 {
    f64::from_bits(u64::from(word) << 32)
}

/// Дальше этого (2^19·π/2) остаток от деления на π/2 fdlibm считает с дополнительной точностью; углы здесь на порядки
/// меньше, и этот путь не перенесён.
const MAX_ANGLE_HIGH: u32 = 0x4139_21fb;

/// Остаток x от деления на π/2 двумя числами (голова и хвост) и номер четверти.
#[allow(clippy::approx_constant, reason = "первые 33 бита π/2, а не само π/2")]
fn rem_pio2(x: f64) -> (i32, f64, f64) {
    const INV_PIO2: f64 = 6.366_197_723_675_813_824_33e-01;
    // π/2 по частям: 33 бита и хвост, следующие 33 и хвост, ещё 33 и хвост
    const PIO2_1: f64 = 1.570_796_326_734_125_614_17e+00;
    const PIO2_1T: f64 = 6.077_100_506_506_192_249_32e-11;
    const PIO2_2: f64 = 6.077_100_506_303_965_976_60e-11;
    const PIO2_2T: f64 = 2.022_266_248_795_950_631_54e-21;
    const PIO2_3: f64 = 2.022_266_248_711_166_455_80e-21;
    const PIO2_3T: f64 = 8.478_427_660_368_899_569_97e-32;
    /// Старшие слова n·π/2, n = 1…32: рядом с ними первого шага не хватает.
    #[rustfmt::skip]
    const NPIO2_HIGH: [u32; 32] = [
        0x3ff9_21fb, 0x4009_21fb, 0x4012_d97c, 0x4019_21fb, 0x401f_6a7a, 0x4022_d97c, 0x4025_fdbb, 0x4029_21fb,
        0x402c_463a, 0x402f_6a7a, 0x4031_475c, 0x4032_d97c, 0x4034_6b9c, 0x4035_fdbb, 0x4037_8fdb, 0x4039_21fb,
        0x403a_b41b, 0x403c_463a, 0x403d_d85a, 0x403f_6a7a, 0x4040_7e4c, 0x4041_475c, 0x4042_106c, 0x4042_d97c,
        0x4043_a28c, 0x4044_6b9c, 0x4045_34ac, 0x4045_fdbb, 0x4046_c6cb, 0x4047_8fdb, 0x4048_58eb, 0x4049_21fb,
    ];

    let ix = high_abs(x);
    if ix <= 0x3fe9_21fb {
        return (0, x, 0.0); // |x| ≤ π/4
    }
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    if ix < 0x4002_d97c {
        // |x| < 3π/4: четверть — плюс или минус первая
        let z = x - sign * PIO2_1;
        let (z, tail) = if ix == 0x3ff9_21fb {
            (z - sign * PIO2_2, sign * PIO2_2T) // у самого π/2 нужны ещё 33 бита
        } else {
            (z, sign * PIO2_1T)
        };
        let y0 = z - tail;
        return (sign as i32, y0, (z - y0) - tail);
    }
    let t = x.abs();
    let n = (t * INV_PIO2 + 0.5) as i32;
    let k = f64::from(n);
    let mut r = t - k * PIO2_1;
    let mut w = k * PIO2_1T; // верно до 85 бит
    let mut y0 = r - w;
    if n >= 32 || ix == NPIO2_HIGH[n as usize - 1] {
        let exponent = (ix >> 20) as i32;
        let lost = |y: f64| exponent - ((high(y) >> 20) & 0x7ff) as i32;
        if lost(y0) > 16 {
            // второй шаг: 118 бит
            let t = r;
            w = k * PIO2_2;
            r = t - w;
            w = k * PIO2_2T - ((t - r) - w);
            y0 = r - w;
            if lost(y0) > 49 {
                // третий: 151 бит, хватает всегда
                let t = r;
                w = k * PIO2_3;
                r = t - w;
                w = k * PIO2_3T - ((t - r) - w);
                y0 = r - w;
            }
        }
    }
    let y1 = (r - y0) - w;
    if x < 0.0 {
        (-n, -y0, -y1)
    } else {
        (n, y0, y1)
    }
}

/// Косинус на [−π/4, π/4]; y — хвост аргумента.
fn kernel_cos(x: f64, y: f64) -> f64 {
    const C1: f64 = 4.166_666_666_666_660_190_37e-02;
    const C2: f64 = -1.388_888_888_887_410_957_49e-03;
    const C3: f64 = 2.480_158_728_947_672_941_78e-05;
    const C4: f64 = -2.755_731_435_139_066_330_35e-07;
    const C5: f64 = 2.087_572_321_298_174_827_90e-09;
    const C6: f64 = -1.135_964_755_778_819_482_65e-11;
    let ix = high_abs(x);
    if ix < 0x3e40_0000 {
        return 1.0; // |x| < 2^-27
    }
    let z = x * x;
    let r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
    if ix < 0x3fd3_3333 {
        return 1.0 - (0.5 * z - (z * r - x * y)); // |x| < 0.3
    }
    let qx = if ix > 0x3fe9_0000 {
        0.28125
    } else {
        from_high(ix - 0x0020_0000) // x/4
    };
    let a = 1.0 - qx;
    a - ((0.5 * z - qx) - (z * r - x * y))
}

/// Синус на [−π/4, π/4]; tail — хвост аргумента (None — аргумент точный).
fn kernel_sin(x: f64, tail: Option<f64>) -> f64 {
    const S1: f64 = -1.666_666_666_666_663_243_48e-01;
    const S2: f64 = 8.333_333_333_322_489_461_24e-03;
    const S3: f64 = -1.984_126_982_985_794_931_34e-04;
    const S4: f64 = 2.755_731_370_707_006_767_89e-06;
    const S5: f64 = -2.505_076_025_340_686_341_95e-08;
    const S6: f64 = 1.589_690_995_211_550_102_21e-10;
    if high_abs(x) < 0x3e40_0000 {
        return x; // |x| < 2^-27
    }
    let z = x * x;
    let v = z * x;
    let r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
    match tail {
        None => x + v * (S1 + z * r),
        Some(y) => x - ((z * (0.5 * y - v * r) - y) - v * S1),
    }
}

/// `Math.sin(x)` до |x| = 2^19·π/2 (≈ 823 550); дальше — функция системы.
pub fn sin(x: f64) -> f64 {
    let ix = high_abs(x);
    if ix <= 0x3fe9_21fb {
        return kernel_sin(x, None);
    }
    if ix > MAX_ANGLE_HIGH {
        return x.sin();
    }
    let (n, y0, y1) = rem_pio2(x);
    match n & 3 {
        0 => kernel_sin(y0, Some(y1)),
        1 => kernel_cos(y0, y1),
        2 => -kernel_sin(y0, Some(y1)),
        _ => -kernel_cos(y0, y1),
    }
}

/// `Math.cos(x)` до |x| = 2^19·π/2 (≈ 823 550); дальше — функция системы.
pub fn cos(x: f64) -> f64 {
    let ix = high_abs(x);
    if ix <= 0x3fe9_21fb {
        return kernel_cos(x, 0.0);
    }
    if ix > MAX_ANGLE_HIGH {
        return x.cos();
    }
    let (n, y0, y1) = rem_pio2(x);
    match n & 3 {
        0 => kernel_cos(y0, y1),
        1 => -kernel_sin(y0, Some(y1)),
        2 => -kernel_cos(y0, y1),
        _ => kernel_sin(y0, Some(y1)),
    }
}

/// `Math.atan(x)`.
pub fn atan(x: f64) -> f64 {
    /// Арктангенс 0.5, 1, 1.5 и бесконечности: голова и хвост.
    const ANCHORS: [(f64, f64); 4] = [
        (
            4.636_476_090_008_060_935_15e-01,
            2.269_877_745_296_168_709_24e-17,
        ),
        (
            std::f64::consts::FRAC_PI_4,
            3.061_616_997_868_383_017_93e-17,
        ),
        (
            9.827_937_232_473_290_540_82e-01,
            1.390_331_103_123_099_845_16e-17,
        ),
        (
            std::f64::consts::FRAC_PI_2,
            6.123_233_995_736_766_035_87e-17,
        ),
    ];
    const T: [f64; 11] = [
        3.333_333_333_333_293_180_27e-01,
        -1.999_999_999_987_648_324_76e-01,
        1.428_571_427_250_346_637_11e-01,
        -1.111_111_040_546_235_578_80e-01,
        9.090_887_133_436_506_561_96e-02,
        -7.691_876_205_044_829_994_95e-02,
        6.661_073_137_387_531_206_69e-02,
        -5.833_570_133_790_573_486_45e-02,
        4.976_877_994_615_932_360_17e-02,
        -3.653_157_274_421_691_552_70e-02,
        1.628_582_011_536_578_236_23e-02,
    ];
    let ix = high_abs(x);
    if x.is_nan() {
        return x;
    }
    if ix >= 0x4410_0000 {
        return std::f64::consts::FRAC_PI_2.copysign(x); // |x| ≥ 2^66
    }
    if ix < 0x3e40_0000 {
        return x; // |x| < 2^-27
    }
    let a = x.abs();
    let (anchor, t) = if ix < 0x3fdc_0000 {
        (None, x) // |x| < 7/16
    } else if ix < 0x3fe6_0000 {
        (Some(ANCHORS[0]), (2.0 * a - 1.0) / (2.0 + a)) // до 11/16
    } else if ix < 0x3ff3_0000 {
        (Some(ANCHORS[1]), (a - 1.0) / (a + 1.0)) // до 19/16
    } else if ix < 0x4003_8000 {
        (Some(ANCHORS[2]), (a - 1.5) / (1.0 + 1.5 * a)) // до 39/16
    } else {
        (Some(ANCHORS[3]), -1.0 / a)
    };
    let z = t * t;
    let w = z * z;
    let s1 = z * (T[0] + w * (T[2] + w * (T[4] + w * (T[6] + w * (T[8] + w * T[10])))));
    let s2 = w * (T[1] + w * (T[3] + w * (T[5] + w * (T[7] + w * T[9]))));
    match anchor {
        None => t - t * (s1 + s2),
        Some((hi, lo)) => {
            let r = hi - ((t * (s1 + s2) - lo) - t);
            if x < 0.0 {
                -r
            } else {
                r
            }
        }
    }
}

/// `Math.atan2(y, x)`.
pub fn atan2(y: f64, x: f64) -> f64 {
    use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI};
    const PI_LO: f64 = 1.224_646_799_147_353_177_2e-16;
    if x.is_nan() || y.is_nan() {
        return f64::NAN;
    }
    if x == 1.0 {
        return atan(y);
    }
    let left = x.is_sign_negative();
    if y == 0.0 {
        return if left { PI.copysign(y) } else { y };
    }
    if x == 0.0 {
        return FRAC_PI_2.copysign(y);
    }
    if x.is_infinite() {
        let r = match (y.is_infinite(), left) {
            (true, false) => FRAC_PI_4,
            (true, true) => 3.0 * FRAC_PI_4,
            (false, false) => 0.0,
            (false, true) => PI,
        };
        return r.copysign(y);
    }
    if y.is_infinite() {
        return FRAC_PI_2.copysign(y);
    }
    // насколько порядок y больше порядка x
    let k = (high_abs(y) as i32 - high_abs(x) as i32) >> 20;
    let up = y.is_sign_negative();
    let (z, left) = if k > 60 {
        (FRAC_PI_2 + 0.5 * PI_LO, false)
    } else if left && k < -60 {
        (0.0, left)
    } else {
        (atan((y / x).abs()), left)
    };
    match (left, up) {
        (false, false) => z,
        (false, true) => -z,
        (true, false) => PI - (z - PI_LO),
        (true, true) => (z - PI_LO) - PI,
    }
}

/// `Math.hypot(...v)`: доли от наибольшего, сумма квадратов с поправкой Кэхэна.
pub fn hypot<const N: usize>(v: [f64; N]) -> f64 {
    let abs = v.map(f64::abs);
    if abs.contains(&f64::INFINITY) {
        return f64::INFINITY;
    }
    let mut top = 0.0;
    for a in abs {
        if a.is_nan() {
            return f64::NAN;
        }
        if a > top {
            top = a;
        }
    }
    if top == 0.0 {
        return 0.0;
    }
    let (mut sum, mut lost) = (0.0, 0.0);
    for a in abs {
        let n = a / top;
        let add = n * n - lost;
        let next = sum + add;
        lost = (next - sum) - add;
        sum = next;
    }
    sum.sqrt() * top
}

/// `Math.round(x)`: половина — вверх, к плюс бесконечности (`f64::round` округляет её от нуля).
pub fn round(x: f64) -> f64 {
    let up = x.ceil();
    if up - 0.5 > x {
        up - 1.0
    } else {
        up
    }
}

/// `Math.min(a, b)`: NaN заразителен, −0 меньше +0.
pub fn min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b || (a == b && a.is_sign_negative()) {
        a
    } else {
        b
    }
}

/// `Math.max(a, b)`: NaN заразителен, +0 больше −0.
pub fn max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b || (a == b && a.is_sign_positive()) {
        a
    } else {
        b
    }
}

/// `Math.exp(x)`.
pub fn exp(x: f64) -> f64 {
    const LN2_HI: f64 = 6.931_471_803_691_238_164_90e-01;
    const LN2_LO: f64 = 1.908_214_929_270_587_700_02e-10;
    const INV_LN2: f64 = std::f64::consts::LOG2_E;
    const P1: f64 = 1.666_666_666_666_660_190_37e-01;
    const P2: f64 = -2.777_777_777_701_559_338_42e-03;
    const P3: f64 = 6.613_756_321_437_934_361_17e-05;
    const P4: f64 = -1.653_390_220_546_525_153_90e-06;
    const P5: f64 = 4.138_136_797_057_238_460_39e-08;
    const TWO_M1000: f64 = 9.332_636_185_032_188_789_90e-302;
    const TWO_1023: f64 = 8.988_465_674_311_579_539e307;

    if x.is_nan() {
        return x;
    }
    if x > 7.097_827_128_933_839_730_96e+02 {
        return f64::INFINITY;
    }
    if x < -7.451_332_191_019_411_084_20e+02 {
        return 0.0;
    }
    let high = (x.abs().to_bits() >> 32) as u32;
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let (mut hi, mut lo, mut k, mut r) = (0.0, 0.0, 0_i32, x);
    if high > 0x3fd6_2e42 {
        // |x| > 0.5 ln 2: x = k·ln 2 + r
        if high < 0x3ff0_a2b2 {
            if x == 1.0 {
                return std::f64::consts::E;
            }
            hi = x - sign * LN2_HI;
            lo = sign * LN2_LO;
            k = if x < 0.0 { -1 } else { 1 };
        } else {
            k = (INV_LN2 * x + 0.5 * sign) as i32;
            let t = f64::from(k);
            hi = x - t * LN2_HI;
            lo = t * LN2_LO;
        }
        r = hi - lo;
    } else if high < 0x3e30_0000 {
        return 1.0 + x; // |x| < 2^-28
    }
    let t = r * r;
    let c = r - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
    if k == 0 {
        return 1.0 - ((r * c) / (c - 2.0) - r);
    }
    let y = 1.0 - ((lo - (r * c) / (2.0 - c)) - hi);
    let two = |p: i32| f64::from_bits(((0x3ff + i64::from(p)) as u64) << 52);
    match k {
        1024 => y * 2.0 * TWO_1023,
        -1021..=1023 => y * two(k),
        _ => y * two(k + 1000) * TWO_M1000,
    }
}

/// `x.toFixed(digits)` для |x| < 1e21 и digits ≤ 20: точная половина округляется от нуля. (Форматтер Rust округляет её
/// к чётной цифре.)
pub fn to_fixed(x: f64, digits: u32) -> String {
    let ax = x.abs();
    let minus = if x < 0.0 { "-" } else { "" };
    // половина последнего разряда бывает, только если x·2^(digits+1) — нечётное целое
    let odd = ax * f64::from(1_u32 << (digits + 1));
    if odd % 2.0 == 1.0 && odd < 9_007_199_254_740_992.0 {
        let n = (odd as u128 * 5_u128.pow(digits)).div_ceil(2);
        let one = 10_u128.pow(digits);
        return if digits == 0 {
            format!("{minus}{n}")
        } else {
            format!(
                "{minus}{}.{:0width$}",
                n / one,
                n % one,
                width = digits as usize
            )
        };
    }
    format!("{minus}{ax:.*}", digits as usize)
}

/// `+x.toFixed(digits)`.
pub fn fixed(x: f64, digits: u32) -> f64 {
    if !x.is_finite() || x.abs() >= 1e21 {
        return x;
    }
    to_fixed(x, digits)
        .parse()
        .expect("десятичная запись числа")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_fixed_like_js() {
        let cases = [
            (0.5, 0, "1"),
            (2.5, 0, "3"),
            (1.005, 2, "1.00"),
            (0.125, 2, "0.13"),
            (0.375, 2, "0.38"),
            (-0.125, 2, "-0.13"),
            (0.0625, 3, "0.063"),
            (1.45, 1, "1.4"),
            (8.0, 2, "8.00"),
            (1000.0, 0, "1000"),
            (-0.0, 1, "0.0"),
        ];
        for (x, d, want) in cases {
            assert_eq!(to_fixed(x, d), want, "{x} {d}");
        }
        assert_eq!(fixed(33.335, 2), 33.34);
    }

    /// Сверка с V8 на сотнях тысяч аргументов — scripts/test/rust-parity-math.test.mjs; здесь — особые случаи.
    #[test]
    fn angles_like_v8() {
        assert_eq!(sin(std::f64::consts::PI), 1.224_646_799_147_353_2e-16);
        assert_eq!(cos(std::f64::consts::FRAC_PI_2), 6.123_233_995_736_766e-17);
        assert_eq!(atan2(-0.0, -1.0), -std::f64::consts::PI);
        assert!(sin(f64::INFINITY).is_nan() && atan2(f64::NAN, 1.0).is_nan());
    }

    #[test]
    fn rounding_and_order_like_js() {
        assert_eq!(round(-2.5), -2.0);
        assert_eq!(round(0.499_999_999_999_999_94), 0.0);
        assert!(round(-0.2).is_sign_negative());
        assert!(min(0.0, -0.0).is_sign_negative() && max(-0.0, 0.0).is_sign_positive());
        assert!(min(f64::NAN, 1.0).is_nan() && max(1.0, f64::NAN).is_nan());
        assert_eq!(hypot([3.0, 4.0]), 5.0);
        assert_eq!(hypot([f64::NAN, f64::INFINITY]), f64::INFINITY);
    }

    #[test]
    fn exp_like_v8() {
        assert_eq!(exp(0.0), 1.0);
        assert_eq!(exp(1.0), std::f64::consts::E);
        assert_eq!(exp(-800.0), 0.0);
        assert_eq!(exp(710.0), f64::INFINITY);
        assert!((exp(-0.25 / 30.0) - 0.991_701_292_638_876_2).abs() < 1e-15);
    }
}
