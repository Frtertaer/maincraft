//! Числа как в V8: `Math.exp` (fdlibm, как в V8 и FreeBSD) и `Number.prototype.toFixed`. Функции системной libm
//! расходятся с ними в последнем бите, а решения должны совпадать на Node и на Rust.

/// `Math.exp(x)`.
#[allow(
    clippy::excessive_precision,
    reason = "константы fdlibm — как в исходнике"
)]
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

    #[test]
    fn exp_like_v8() {
        assert_eq!(exp(0.0), 1.0);
        assert_eq!(exp(1.0), std::f64::consts::E);
        assert_eq!(exp(-800.0), 0.0);
        assert_eq!(exp(710.0), f64::INFINITY);
        assert!((exp(-0.25 / 30.0) - 0.991_701_292_638_876_2).abs() < 1e-15);
    }
}
