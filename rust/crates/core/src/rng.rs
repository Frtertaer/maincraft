//! Детерминированный генератор sfc32 с сидом из строк (порт `modules/core/src/rng.js`).

/// cyrb128: хеш строк → состояние sfc32. Части соединяются знаком «␟»; строка — единицы UTF-16, как в JS.
pub fn hash_seed(parts: &[&str]) -> [u32; 4] {
    let mut h = [
        1_779_033_703_u32,
        3_144_134_277,
        1_013_904_242,
        2_773_480_762,
    ];
    for unit in parts.join("␟").encode_utf16() {
        let k = u32::from(unit);
        let first = h[1] ^ (h[0] ^ k).wrapping_mul(597_399_067);
        h = [
            first,
            h[2] ^ (h[1] ^ k).wrapping_mul(2_869_860_233),
            h[3] ^ (h[2] ^ k).wrapping_mul(951_274_213),
            first ^ (h[3] ^ k).wrapping_mul(2_716_044_179),
        ];
    }
    let mut a = (h[2] ^ (h[0] >> 18)).wrapping_mul(597_399_067);
    let mut b = (h[3] ^ (h[1] >> 22)).wrapping_mul(2_869_860_233);
    let mut c = (a ^ (h[2] >> 17)).wrapping_mul(951_274_213);
    let mut d = (b ^ (h[3] >> 19)).wrapping_mul(2_716_044_179);
    a ^= b ^ c ^ d;
    b ^= a;
    c ^= a;
    d ^= a;
    [a, b, c, d]
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rng {
    s: [u32; 4],
}

impl Rng {
    pub fn new(seed: &str) -> Self {
        Self::from_state(hash_seed(&[seed]))
    }

    /// Готовое состояние (`new Rng([a, b, c, d])`) — тоже с разогревом: первые выходы sfc32 коррелируют с сидом.
    pub fn from_state(s: [u32; 4]) -> Self {
        let mut rng = Self { s };
        for _ in 0..12 {
            rng.next_u32();
        }
        rng
    }

    pub fn next_u32(&mut self) -> u32 {
        let [a, b, c, d] = self.s;
        let d = d.wrapping_add(1);
        let t = a.wrapping_add(b).wrapping_add(d);
        self.s = [
            b ^ (b >> 9),
            c.wrapping_add(c << 3),
            c.rotate_left(21).wrapping_add(t),
            d,
        ];
        t
    }

    /// Равномерно [0, 1).
    pub fn float(&mut self) -> f64 {
        f64::from(self.next_u32()) / 4_294_967_296.0
    }

    /// Равномерно [lo, hi).
    pub fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.float()
    }

    /// Целое из [lo, hi] включительно, без смещения по модулю.
    ///
    /// # Panics
    /// При lo > hi: выбирать не из чего.
    pub fn int(&mut self, lo: i32, hi: i32) -> i32 {
        let span = usize::try_from(i64::from(hi) - i64::from(lo) + 1).unwrap_or(0);
        (i64::from(lo) + self.index(span) as i64) as i32
    }

    /// Номер из [0, n) без смещения по модулю.
    ///
    /// # Panics
    /// При n = 0: выбирать не из чего.
    pub fn index(&mut self, n: usize) -> usize {
        let span = u64::try_from(n).expect("размер в u64");
        assert!(span > 0, "выбор из пустого набора");
        let limit = (1_u64 << 32) - (1_u64 << 32) % span;
        loop {
            let x = u64::from(self.next_u32());
            if x < limit {
                return (x % span) as usize;
            }
        }
    }

    pub fn chance(&mut self, p: f64) -> bool {
        self.float() < p
    }

    pub fn pick<'a, T>(&mut self, list: &'a [T]) -> &'a T {
        &list[self.index(list.len())]
    }

    /// Независимый поток от текущего состояния и метки. В JS слова состояния — знаковые, так они и печатаются.
    pub fn fork(&self, label: &str) -> Self {
        let words = self.s.map(|x| (x as i32).to_string());
        let [a, b, c, d] = &words;
        Self::from_state(hash_seed(&[a, b, c, d, label]))
    }

    pub fn state(&self) -> [u32; 4] {
        self.s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_seed_same_stream_and_index_is_in_range() {
        let (mut a, mut b) = (Rng::new("чужой:1"), Rng::new("чужой:1"));
        assert_eq!(a.next_u32(), b.next_u32());
        assert_ne!(Rng::new("1").state(), Rng::new("2").state());
        assert!((0..1000).all(|_| a.index(3) < 3 && (0.0..1.0).contains(&b.float())));
        assert!((0..1000).all(|_| (-2..=5).contains(&a.int(-2, 5))));
    }
}
