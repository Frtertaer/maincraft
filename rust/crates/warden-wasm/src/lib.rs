//! Тактика Вардена в WebAssembly. Ею пользуется бот на Node через обёртку `modules/warden-killer/wasm/controller.js`.
//!
//! Экземпляр модуля ведёт один бой; после боя обёртка бросает его вместе с памятью. Данные идут через общую память:
//! обёртка пишет блоки мира по адресу от [`world`] и числа по адресу от [`numbers`], ответ приходит туда же. Порядок
//! чисел — в [`maincraft_warden::flat`].
//!
//! Паника для JS — безымянный `unreachable`, поэтому её текст остаётся здесь: [`error`].

use maincraft_warden::flat;
use maincraft_warden::geom::Cell;
use maincraft_warden::tactic::Tactic;
use maincraft_warden::voxel::{Block, World};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Чисел за один вызов; самый длинный — начало боя.
const MOST: usize = 128;

static NUMBERS: Mutex<[f64; MOST]> = Mutex::new([0.0; MOST]);
static WORLD: Mutex<Option<World>> = Mutex::new(None);
static TACTIC: Mutex<Option<Tactic>> = Mutex::new(None);
static NAMES: Mutex<String> = Mutex::new(String::new());
/// Первая паника. Экземпляр после неё мёртв: замки остались заняты, и об них споткнётся любой следующий вызов.
static ERROR: Mutex<String> = Mutex::new(String::new());

fn lock<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Где числа: сюда наблюдение, отсюда ответ.
#[no_mangle]
pub extern "C" fn numbers() -> *mut f64 {
    lock(&NUMBERS).as_mut_ptr()
}

/// Новый мир из воздуха; ответ — куда писать номера блоков, по байту на клетку.
#[no_mangle]
pub extern "C" fn world(x: i32, y: i32, z: i32) -> *mut u8 {
    std::panic::set_hook(Box::new(|panic| {
        let mut error = lock(&ERROR);
        if error.is_empty() {
            *error = panic.to_string();
        }
    }));
    let mut world = lock(&WORLD);
    let world = world.insert(World::new(Cell::new(x, y, z), Block::Air));
    world.blocks_mut().as_mut_ptr()
}

/// Начать бой: в числах первое наблюдение и числа тактики. Ответ — чем тактика занята.
#[no_mangle]
pub extern "C" fn start() {
    let (first, params) = flat::beginning(&*lock(&NUMBERS));
    let world = lock(&WORLD);
    let world = world.as_ref().expect("сначала world");
    let mut tactic = lock(&TACTIC);
    let tactic = tactic.insert(Tactic::new(&first, world, params));
    reply(&flat::status(tactic));
}

/// Тик боя: в числах наблюдение. Ответ — чем тактика занята и её действие.
#[no_mangle]
pub extern "C" fn tick() {
    let observation = flat::observation(&*lock(&NUMBERS));
    let (world, mut tactic) = (lock(&WORLD), lock(&TACTIC));
    let world = world.as_ref().expect("сначала world");
    let tactic = tactic.as_mut().expect("сначала start");
    let action = tactic.tick(&observation, world);
    reply(&[&flat::status(tactic)[..], &flat::action(&action)].concat());
}

/// Сводка боя.
#[no_mangle]
pub extern "C" fn summary() {
    let tactic = lock(&TACTIC);
    reply(&flat::summary(tactic.as_ref().expect("сначала start")));
}

fn reply(with: &[f64]) {
    lock(&NUMBERS)[..with.len()].copy_from_slice(with);
}

/// Списки имён в JSON.
#[no_mangle]
pub extern "C" fn names() -> *const u8 {
    let mut names = lock(&NAMES);
    *names = flat::names();
    names.as_ptr()
}

#[no_mangle]
pub extern "C" fn names_len() -> usize {
    lock(&NAMES).len()
}

/// Текст паники.
#[no_mangle]
pub extern "C" fn error() -> *const u8 {
    lock(&ERROR).as_ptr()
}

#[no_mangle]
pub extern "C" fn error_len() -> usize {
    lock(&ERROR).len()
}
