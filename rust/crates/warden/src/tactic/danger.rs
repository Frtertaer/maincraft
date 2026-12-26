//! Карта опасности: что Варден достаёт оттуда, куда может прийти.
//!
//! Клетка безопасна, если до любой такой клетки не меньше 15 блоков (с запасом) по горизонтали либо 20 по вертикали:
//! тогда не достаёт ни Sonic Boom, ни удар. Для этого у каждого столбца арены хранятся самая низкая и самая высокая из
//! клеток Вардена в круге радиуса 15. Круг набирается из строк: сначала высоты в окнах вдоль x, потом их сумма по z.

use super::params::Params;
use crate::geom::Cell;
use crate::mechanics::sonic_boom;
use maincraft_core::math::max;

/// Самая низкая и самая высокая клетка из набора.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Heights {
    low: i16,
    high: i16,
}

impl Heights {
    const NONE: Self = Self {
        low: i16::MAX,
        high: i16::MIN,
    };

    fn is_empty(self) -> bool {
        self == Self::NONE
    }

    fn join(self, o: Self) -> Self {
        Self {
            low: self.low.min(o.low),
            high: self.high.max(o.high),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Danger {
    size: Cell,
    /// Безопасная разница высот.
    gap: f64,
    /// Строки круга: сдвиг по z и полуширина.
    circle: Vec<(i32, usize)>,
    /// Высоты в окнах полуширины 0, 1, 2… вдоль x.
    rows: Vec<Vec<Heights>>,
    /// И в круге вокруг столбца.
    around: Vec<Heights>,
    /// Сколько проходов по столбцам сделано.
    passes: usize,
}

impl Danger {
    /// size — размер мира.
    pub fn new(size: Cell, params: &Params) -> Self {
        let columns = (size.x * size.z) as usize;
        let circle = circle_rows(sonic_boom::RANGE.0 + params.margin_h);
        let widest = circle.iter().map(|&(_, half)| half).max().unwrap_or(0);
        Self {
            size,
            gap: sonic_boom::RANGE.1 + params.margin_v,
            circle,
            rows: vec![vec![Heights::NONE; columns]; widest + 1],
            around: vec![Heights::NONE; columns],
            passes: 0,
        }
    }

    /// Сюда может прийти Варден.
    pub fn add(&mut self, c: Cell) {
        let y = c.y as i16;
        let column = &mut self.rows[0][(c.z * self.size.x + c.x) as usize];
        *column = column.join(Heights { low: y, high: y });
    }

    /// Один проход по всем столбцам и его цена. None — карта готова.
    pub fn spread(&mut self) -> Option<u32> {
        const COLUMNS_PER_UNIT: u32 = 230;
        let widest = self.rows.len() - 1;
        if self.passes < widest {
            self.widen(self.passes + 1);
        } else {
            let &(shift, half) = self.circle.get(self.passes - widest)?;
            self.add_row(shift, half);
        }
        self.passes += 1;
        Some((self.around.len() as u32).div_ceil(COLUMNS_PER_UNIT))
    }

    /// Окно полуширины half — два окна на клетку уже, сдвинутые влево и вправо.
    fn widen(&mut self, half: usize) {
        let side = self.size.x as usize;
        let (narrower, wider) = self.rows.split_at_mut(half);
        let from = narrower[half - 1].chunks_exact(side);
        for (from, to) in from.zip(wider[0].chunks_exact_mut(side)) {
            for (x, to) in to.iter_mut().enumerate() {
                let around = from[x.saturating_sub(1)..side.min(x + 2)].iter();
                *to = around.fold(Heights::NONE, |all, &h| all.join(h));
            }
        }
    }

    fn add_row(&mut self, shift: i32, half: usize) {
        let (side, depth) = (self.size.x, self.size.z);
        for z in (-shift).max(0)..depth.min(depth - shift) {
            let row = |z: i32| (z * side) as usize..((z + 1) * side) as usize;
            let from = &self.rows[half][row(z + shift)];
            for (to, &h) in self.around[row(z)].iter_mut().zip(from) {
                *to = to.join(h);
            }
        }
    }

    fn heights(&self, x: i32, z: i32) -> Option<Heights> {
        let inside = x >= 0 && z >= 0 && x < self.size.x && z < self.size.z;
        inside.then(|| self.around[(z * self.size.x + x) as usize])
    }

    /// Безопасна ли клетка ног.
    pub fn is_safe(&self, c: Cell) -> bool {
        let far = |gap: i32| f64::from(gap) >= self.gap;
        self.heights(c.x, c.z).is_some_and(|h| {
            h.is_empty() || far(c.y - i32::from(h.high)) || far(i32::from(h.low) - c.y)
        })
    }

    /// С какой высоты безопасен столб: на вершине бот подходит к краю, поэтому считаются и соседние столбцы.
    /// None — безопасен любой.
    pub fn safe_top(&self, c: Cell) -> Option<f64> {
        let near = (-1..=1).flat_map(|dz| (-1..=1).map(move |dx| (c.x + dx, c.z + dz)));
        let all = near
            .filter_map(|(x, z)| self.heights(x, z))
            .fold(Heights::NONE, Heights::join);
        (!all.is_empty()).then(|| f64::from(all.high) + self.gap)
    }
}

/// Строки круга: для сдвига dz — наибольшая полуширина, при которой клетка ещё ближе radius к квадрату столбца.
fn circle_rows(radius: f64) -> Vec<(i32, usize)> {
    let inside = |dx: f64, dz: f64| dx * dx + dz * dz < radius * radius;
    let reach = (radius + 0.5).ceil() as i32;
    (-reach..=reach)
        .filter_map(|shift| {
            let dz = max(0.0, f64::from(shift.abs()) - 0.5);
            let half = (0..).take_while(|&k| inside(max(0.0, f64::from(k) - 0.5), dz));
            half.last().map(|k: i32| (shift, k as usize))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use maincraft_core::rng::Rng;

    #[test]
    fn heights_in_the_circle_match_a_full_scan() {
        let size = Cell::new(48, 60, 53);
        let mut rng = Rng::new("карта опасности");
        for margin_h in [0.0, 0.386, 1.0, 3.0] {
            let params = Params {
                margin_h,
                ..Params::default()
            };
            let mut danger = Danger::new(size, &params);
            let mut any = || Cell::new(rng.int(0, 47), rng.int(0, 59), rng.int(0, 52));
            let cells: Vec<Cell> = (0..30).map(|_| any()).collect();
            cells.iter().for_each(|&c| danger.add(c));
            while danger.spread().is_some() {}

            let gap = |a: i32, b: i32| max(0.0, f64::from((a - b).abs()) - 0.5);
            let radius = sonic_boom::RANGE.0 + margin_h;
            for (x, z) in (0..size.x).flat_map(|x| (0..size.z).map(move |z| (x, z))) {
                let near = cells.iter().filter(|c| {
                    let (dx, dz) = (gap(c.x, x), gap(c.z, z));
                    dx * dx + dz * dz < radius * radius
                });
                let expected = near.fold(Heights::NONE, |all, c| {
                    let y = c.y as i16;
                    all.join(Heights { low: y, high: y })
                });
                assert_eq!(danger.heights(x, z), Some(expected), "{x} {z}");
            }
        }
    }

    #[test]
    fn a_cell_is_safe_far_away_high_above_or_deep_below() {
        let mut danger = Danger::new(Cell::new(64, 64, 64), &Params::default());
        danger.add(Cell::new(20, 30, 20));
        while danger.spread().is_some() {}
        let is_safe = |x, y| danger.is_safe(Cell::new(x, y, 20));
        // запас — блок: 16 по горизонтали от края клетки, 21 по вертикали
        assert!(!is_safe(36, 30) && is_safe(37, 30));
        assert!(!is_safe(20, 50) && is_safe(20, 51));
        assert!(!is_safe(20, 10) && is_safe(20, 9));
        assert!(!danger.is_safe(Cell::new(-1, 30, 20)), "за краем мира");
        // у столба считаются и соседние столбцы: опасны столбцы 4–36
        let top = [2, 3, 37, 38].map(|x| danger.safe_top(Cell::new(x, 30, 20)));
        assert_eq!(top, [None, Some(51.0), Some(51.0), None]);
    }
}
