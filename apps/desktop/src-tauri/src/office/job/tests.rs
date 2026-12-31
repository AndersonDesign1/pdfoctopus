// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;

/// A conversion slot of its own, for a test.
fn slot() -> (Arc<Conversions>, Running, Arc<Job>) {
    let conversions = Arc::new(Conversions::default());
    let running = conversions.start().unwrap();
    let job = running.job.clone();
    (conversions, running, job)
}

#[test]
fn a_conversion_returns_what_the_work_returns() {
    let (conversions, running, _) = slot();
    let result = run_with_limit(
        OfficeApp::Word,
        running,
        Duration::from_secs(10),
        |_| Ok(vec![1, 2, 3]),
        |_, _| panic!("nothing to stop"),
    );
    assert_eq!(result, Ok(vec![1, 2, 3]));
    // Free again as soon as the answer is in.
    let running = conversions.start().unwrap();
    let result: Result<(), _> = run_with_limit(
        OfficeApp::Word,
        running,
        Duration::from_secs(10),
        |_| Err(OfficeError::Corrupt(OfficeApp::Word)),
        |_, _| {},
    );
    assert_eq!(result, Err(OfficeError::Corrupt(OfficeApp::Word)));
    let running = conversions.start().unwrap();
    let result: Result<(), _> = run_with_limit(
        OfficeApp::Word,
        running,
        Duration::from_secs(10),
        |_| panic!("Office went away"),
        |_, _| {},
    );
    assert!(matches!(
        result,
        Err(OfficeError::Failed(OfficeApp::Word, _))
    ));
    assert!(conversions.start().is_ok());
}

/// Work that hangs like a COM call stuck behind an invisible dialog: it returns only once
/// its "Office process" is ended.
fn hanging_work(
    ended: Arc<AtomicBool>,
) -> impl FnOnce(Arc<Job>) -> Result<(), OfficeError> + Send + 'static {
    move |job: Arc<Job>| {
        job.set_process(4242);
        job.add_own_windows(&[7, 8]);
        job.add_own_windows(&[8]);
        while !ended.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(10));
        }
        Err(OfficeError::Failed(OfficeApp::Excel, "disconnected".into()))
    }
}

#[test]
fn a_conversion_that_takes_too_long_is_stopped() {
    let (_conversions, running, job) = slot();
    let ended = Arc::new(AtomicBool::new(false));
    let stopped = Arc::new(Mutex::new(Vec::new()));
    let start = Instant::now();
    let result = run_with_limit(
        OfficeApp::Excel,
        running,
        Duration::from_millis(300),
        hanging_work(ended.clone()),
        {
            let (ended, stopped) = (ended.clone(), stopped.clone());
            move |pid, own: &[isize]| {
                assert_eq!(own, [7, 8]);
                stopped.lock().unwrap().push(pid);
                ended.store(true, Ordering::SeqCst);
            }
        },
    );
    assert_eq!(result, Err(OfficeError::Timeout(OfficeApp::Excel)));
    assert_eq!(*stopped.lock().unwrap(), vec![4242]);
    assert!(job.cancelled());
    assert!(start.elapsed() < Duration::from_secs(5));
}

#[test]
fn a_conversion_can_be_cancelled() {
    let conversions = Arc::new(Conversions::default());
    assert!(!conversions.cancel());
    let running = conversions.start().unwrap();
    // One at a time.
    assert_eq!(conversions.start().err(), Some(OfficeError::Busy));
    let ended = Arc::new(AtomicBool::new(false));
    let canceller = {
        let conversions = conversions.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            assert!(conversions.cancel());
        })
    };
    let result = run_with_limit(
        OfficeApp::Word,
        running,
        Duration::from_secs(60),
        hanging_work(ended.clone()),
        {
            let ended = ended.clone();
            move |_, _: &[isize]| ended.store(true, Ordering::SeqCst)
        },
    );
    canceller.join().unwrap();
    assert_eq!(result, Err(OfficeError::Cancelled));
    assert!(ended.load(Ordering::SeqCst));
    // The work has ended (within the cleanup wait): the next one can start.
    assert!(conversions.start().is_ok());
}

#[test]
fn a_stuck_conversion_keeps_new_ones_out_until_it_ends() {
    // No Office process to end (it couldn't be stopped), and the work doesn't notice the
    // cancel: the wait still ends, but the slot stays taken until the work really ends.
    let (conversions, running, _) = slot();
    let release = Arc::new(AtomicBool::new(false));
    let result: Result<(), _> = run_with_limit(
        OfficeApp::PowerPoint,
        running,
        Duration::from_millis(100),
        {
            let release = release.clone();
            move |_| {
                while !release.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(OfficeError::Cancelled)
            }
        },
        |_, _| panic!("no process to end"),
    );
    assert_eq!(result, Err(OfficeError::Timeout(OfficeApp::PowerPoint)));
    assert_eq!(conversions.start().err(), Some(OfficeError::Busy));
    release.store(true, Ordering::SeqCst);
    let start = Instant::now();
    while conversions.start().is_err() {
        assert!(start.elapsed() < Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn only_someone_elses_window_counts() {
    // PowerPoint shows the conversion's own window: that one doesn't keep it running.
    assert!(!someone_elses_window(&[], &[]));
    assert!(!someone_elses_window(&[11], &[11, 12]));
    assert!(someone_elses_window(&[11, 13], &[11, 12]));
    assert!(someone_elses_window(&[13], &[]));
}

#[test]
fn office_is_left_running_only_for_someone_else() {
    let idle = Usage {
        visible: false,
        open_files: 0,
    };
    let open = Usage {
        visible: false,
        open_files: 1,
    };
    let visible = Usage {
        visible: true,
        open_files: 0,
    };
    assert!(!leave_running(false, Some(idle), false));
    assert!(leave_running(true, Some(idle), false));
    assert!(leave_running(false, Some(open), true));
    assert!(leave_running(false, Some(visible), false));
    // Visible only because the conversion made it so (PowerPoint): quit.
    assert!(!leave_running(false, Some(visible), true));
    // Office can't say: unknown counts as in use.
    assert!(leave_running(false, None, false));
    assert!(leave_running(false, None, true));
}
