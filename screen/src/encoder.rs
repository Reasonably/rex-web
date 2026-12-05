//! H.264 encoding with VideoToolbox, the Mac's hardware video encoder.
//!
//! The encoder takes the CVPixelBuffers that ScreenCaptureKit gives and
//! turns them into Annex B access units (NAL units with start codes), the
//! format that the browser's WebCodecs VideoDecoder reads without extra
//! setup. Keyframes carry the SPS and PPS in front.

use std::ffi::c_void;
use std::ptr;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

type OSStatus = i32;
type CFTypeRef = *const c_void;
type CFStringRef = *const c_void;
type CFDictionaryRef = *const c_void;
type Session = *mut c_void;
type SampleBuffer = *mut c_void;
pub type PixelBuffer = *mut c_void;

#[repr(C)]
#[derive(Clone, Copy)]
struct CMTime {
    value: i64,
    timescale: i32,
    flags: u32,
    epoch: i64,
}

impl CMTime {
    fn micros(us: i64) -> Self {
        CMTime { value: us, timescale: 1_000_000, flags: 1, epoch: 0 }
    }
    const INVALID: CMTime = CMTime { value: 0, timescale: 0, flags: 0, epoch: 0 };
}

type OutputCallback =
    extern "C" fn(refcon: *mut c_void, frame_refcon: *mut c_void, status: OSStatus, flags: u32, sample: SampleBuffer);

#[link(name = "VideoToolbox", kind = "framework")]
unsafe extern "C" {
    fn VTCompressionSessionCreate(
        allocator: CFTypeRef,
        width: i32,
        height: i32,
        codec: u32,
        encoder_spec: CFDictionaryRef,
        source_attrs: CFDictionaryRef,
        compressed_allocator: CFTypeRef,
        callback: OutputCallback,
        refcon: *mut c_void,
        out: *mut Session,
    ) -> OSStatus;
    fn VTSessionSetProperty(session: Session, key: CFStringRef, value: CFTypeRef) -> OSStatus;
    fn VTCompressionSessionPrepareToEncodeFrames(session: Session) -> OSStatus;
    fn VTCompressionSessionEncodeFrame(
        session: Session,
        image: PixelBuffer,
        pts: CMTime,
        duration: CMTime,
        props: CFDictionaryRef,
        frame_refcon: *mut c_void,
        info_out: *mut u32,
    ) -> OSStatus;
    fn VTCompressionSessionInvalidate(session: Session);

    static kVTCompressionPropertyKey_RealTime: CFStringRef;
    static kVTCompressionPropertyKey_ProfileLevel: CFStringRef;
    static kVTCompressionPropertyKey_AllowFrameReordering: CFStringRef;
    static kVTCompressionPropertyKey_AverageBitRate: CFStringRef;
    static kVTCompressionPropertyKey_MaxKeyFrameInterval: CFStringRef;
    static kVTCompressionPropertyKey_ExpectedFrameRate: CFStringRef;
    static kVTProfileLevel_H264_ConstrainedHigh_AutoLevel: CFStringRef;
    static kVTEncodeFrameOptionKey_ForceKeyFrame: CFStringRef;
    static kVTVideoEncoderSpecification_EnableLowLatencyRateControl: CFStringRef;
}

#[link(name = "CoreMedia", kind = "framework")]
unsafe extern "C" {
    fn CMSampleBufferGetDataBuffer(sample: SampleBuffer) -> *mut c_void;
    fn CMBlockBufferGetDataLength(block: *mut c_void) -> usize;
    fn CMBlockBufferCopyDataBytes(block: *mut c_void, offset: usize, len: usize, dest: *mut c_void) -> OSStatus;
    fn CMSampleBufferGetFormatDescription(sample: SampleBuffer) -> *const c_void;
    fn CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
        desc: *const c_void,
        index: usize,
        ptr_out: *mut *const u8,
        size_out: *mut usize,
        count_out: *mut usize,
        nal_header_len_out: *mut i32,
    ) -> OSStatus;
    fn CMSampleBufferGetSampleAttachmentsArray(sample: SampleBuffer, create: u8) -> CFTypeRef;
    static kCMSampleAttachmentKey_NotSync: CFStringRef;
}

#[link(name = "CoreVideo", kind = "framework")]
unsafe extern "C" {
    fn CVPixelBufferGetWidth(buffer: PixelBuffer) -> usize;
    fn CVPixelBufferGetHeight(buffer: PixelBuffer) -> usize;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    fn CFRelease(cf: CFTypeRef);
    fn CFNumberCreate(allocator: CFTypeRef, kind: isize, value: *const c_void) -> CFTypeRef;
    fn CFDictionaryCreate(
        allocator: CFTypeRef,
        keys: *const CFTypeRef,
        values: *const CFTypeRef,
        count: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> CFDictionaryRef;
    fn CFArrayGetCount(array: CFTypeRef) -> isize;
    fn CFArrayGetValueAtIndex(array: CFTypeRef, index: isize) -> CFTypeRef;
    fn CFDictionaryGetValue(dict: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
    fn CFBooleanGetValue(boolean: CFTypeRef) -> u8;
    static kCFBooleanTrue: CFTypeRef;
    static kCFBooleanFalse: CFTypeRef;
    static kCFTypeDictionaryKeyCallBacks: c_void;
    static kCFTypeDictionaryValueCallBacks: c_void;
}

const K_CF_NUMBER_SINT32: isize = 3;
const CODEC_H264: u32 = u32::from_be_bytes(*b"avc1");

/// One encoded frame, ready to send.
pub struct Frame {
    pub key: bool,
    pub pts_us: i64,
    /// Annex B bytes.
    pub data: Vec<u8>,
    /// Set on keyframes: the WebCodecs codec string, such as avc1.640028.
    pub codec: Option<String>,
    pub width: u32,
    pub height: u32,
}

type Sink = Box<dyn Fn(Frame) + Send + Sync>;

struct Shared {
    sink: Sink,
    width: u32,
    height: u32,
}

struct Inner {
    session: Session,
    shared: *mut Shared,
    width: u32,
    height: u32,
    /// The last captured picture, kept so that a keyframe can be made while
    /// the screen does not change (ScreenCaptureKit sends nothing then).
    last: PixelBuffer,
}

unsafe impl Send for Inner {}

pub struct Encoder {
    inner: Mutex<Option<Inner>>,
    sink: std::sync::Arc<dyn Fn(Frame) + Send + Sync>,
    force_key: AtomicBool,
    bitrate: i32,
    start: std::time::Instant,
}

fn cf_i32(v: i32) -> CFTypeRef {
    unsafe { CFNumberCreate(ptr::null(), K_CF_NUMBER_SINT32, &v as *const i32 as *const c_void) }
}

fn cf_dict(pairs: &[(CFStringRef, CFTypeRef)]) -> CFDictionaryRef {
    let keys: Vec<CFTypeRef> = pairs.iter().map(|p| p.0).collect();
    let values: Vec<CFTypeRef> = pairs.iter().map(|p| p.1).collect();
    unsafe {
        CFDictionaryCreate(
            ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            pairs.len() as isize,
            &kCFTypeDictionaryKeyCallBacks,
            &kCFTypeDictionaryValueCallBacks,
        )
    }
}

impl Encoder {
    pub fn new(bitrate: i32, sink: impl Fn(Frame) + Send + Sync + 'static) -> Self {
        Encoder {
            inner: Mutex::new(None),
            sink: std::sync::Arc::new(sink),
            force_key: AtomicBool::new(true),
            bitrate,
            start: std::time::Instant::now(),
        }
    }

    fn create(&self, width: u32, height: u32) -> Result<Inner, OSStatus> {
        let sink = self.sink.clone();
        let shared = Box::into_raw(Box::new(Shared { sink: Box::new(move |f| sink(f)), width, height }));
        let mut session: Session = ptr::null_mut();
        unsafe {
            let spec = cf_dict(&[(kVTVideoEncoderSpecification_EnableLowLatencyRateControl, kCFBooleanTrue)]);
            let status = VTCompressionSessionCreate(
                ptr::null(),
                width as i32,
                height as i32,
                CODEC_H264,
                spec,
                ptr::null(),
                ptr::null(),
                on_output,
                shared as *mut c_void,
                &mut session,
            );
            CFRelease(spec);
            if status != 0 {
                drop(Box::from_raw(shared));
                return Err(status);
            }
            VTSessionSetProperty(session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
            VTSessionSetProperty(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
            VTSessionSetProperty(
                session,
                kVTCompressionPropertyKey_ProfileLevel,
                kVTProfileLevel_H264_ConstrainedHigh_AutoLevel,
            );
            for (key, value) in [
                (kVTCompressionPropertyKey_AverageBitRate, self.bitrate),
                // New viewers ask for a keyframe, so regular ones are rarely needed.
                (kVTCompressionPropertyKey_MaxKeyFrameInterval, 600),
                (kVTCompressionPropertyKey_ExpectedFrameRate, 30),
            ] {
                let n = cf_i32(value);
                VTSessionSetProperty(session, key, n);
                CFRelease(n);
            }
            VTCompressionSessionPrepareToEncodeFrames(session);
        }
        tracing::info!(width, height, "encoder ready");
        Ok(Inner { session, shared, width, height, last: ptr::null_mut() })
    }

    /// Asks for the next frame to be a keyframe. If the screen is still,
    /// encodes the last picture again so the keyframe goes out now.
    pub fn request_keyframe(&self) {
        self.force_key.store(true, Ordering::SeqCst);
        let mut guard = self.inner.lock().unwrap();
        if let Some(inner) = guard.as_mut() {
            let last = inner.last;
            if !last.is_null() {
                self.encode_locked(inner, last);
            }
        }
    }

    /// Encodes one picture from ScreenCaptureKit.
    pub fn encode(&self, buffer: PixelBuffer) {
        let (w, h) = unsafe { (CVPixelBufferGetWidth(buffer) as u32, CVPixelBufferGetHeight(buffer) as u32) };
        let mut guard = self.inner.lock().unwrap();
        if guard.as_ref().is_some_and(|i| i.width != w || i.height != h) {
            if let Some(old) = guard.take() {
                destroy(old);
            }
            self.force_key.store(true, Ordering::SeqCst);
        }
        if guard.is_none() {
            match self.create(w, h) {
                Ok(inner) => *guard = Some(inner),
                Err(status) => {
                    tracing::error!(status, "cannot create the encoder");
                    return;
                }
            }
        }
        let inner = guard.as_mut().unwrap();
        unsafe {
            CFRetain(buffer);
            if !inner.last.is_null() {
                CFRelease(inner.last);
            }
        }
        inner.last = buffer;
        self.encode_locked(inner, buffer);
    }

    fn encode_locked(&self, inner: &mut Inner, buffer: PixelBuffer) {
        let pts = CMTime::micros(self.start.elapsed().as_micros() as i64);
        let force = self.force_key.swap(false, Ordering::SeqCst);
        unsafe {
            let props = if force {
                cf_dict(&[(kVTEncodeFrameOptionKey_ForceKeyFrame, kCFBooleanTrue)])
            } else {
                ptr::null()
            };
            let status = VTCompressionSessionEncodeFrame(
                inner.session,
                buffer,
                pts,
                CMTime::INVALID,
                props,
                ptr::null_mut(),
                ptr::null_mut(),
            );
            if !props.is_null() {
                CFRelease(props);
            }
            if status != 0 {
                tracing::warn!(status, "encode failed");
            }
        }
    }

    /// Stops encoding and frees the session, for when nobody watches.
    pub fn reset(&self) {
        if let Some(old) = self.inner.lock().unwrap().take() {
            destroy(old);
        }
        self.force_key.store(true, Ordering::SeqCst);
    }
}

fn destroy(inner: Inner) {
    unsafe {
        VTCompressionSessionInvalidate(inner.session);
        CFRelease(inner.session);
        if !inner.last.is_null() {
            CFRelease(inner.last);
        }
        // Invalidate waits for pending frames, so the callback is done with it.
        drop(Box::from_raw(inner.shared));
    }
}

extern "C" fn on_output(refcon: *mut c_void, _frame: *mut c_void, status: OSStatus, _flags: u32, sample: SampleBuffer) {
    if status != 0 || sample.is_null() {
        return;
    }
    let shared = unsafe { &*(refcon as *const Shared) };
    unsafe {
        let key = is_keyframe(sample);
        let mut data = Vec::new();
        let mut codec = None;
        if key {
            let desc = CMSampleBufferGetFormatDescription(sample);
            for i in 0..2 {
                let mut p: *const u8 = ptr::null();
                let mut n = 0usize;
                let s = CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                    desc,
                    i,
                    &mut p,
                    &mut n,
                    ptr::null_mut(),
                    ptr::null_mut(),
                );
                if s == 0 && !p.is_null() {
                    let set = std::slice::from_raw_parts(p, n);
                    if i == 0 && n >= 4 {
                        codec = Some(format!("avc1.{:02x}{:02x}{:02x}", set[1], set[2], set[3]));
                    }
                    data.extend_from_slice(&[0, 0, 0, 1]);
                    data.extend_from_slice(set);
                }
            }
        }
        let block = CMSampleBufferGetDataBuffer(sample);
        let len = CMBlockBufferGetDataLength(block);
        let mut avcc = vec![0u8; len];
        CMBlockBufferCopyDataBytes(block, 0, len, avcc.as_mut_ptr() as *mut c_void);
        // AVCC: each NAL unit has a 4-byte big-endian length. Annex B: a start code.
        let mut i = 0;
        while i + 4 <= avcc.len() {
            let n = u32::from_be_bytes([avcc[i], avcc[i + 1], avcc[i + 2], avcc[i + 3]]) as usize;
            i += 4;
            if i + n > avcc.len() {
                break;
            }
            data.extend_from_slice(&[0, 0, 0, 1]);
            data.extend_from_slice(&avcc[i..i + n]);
            i += n;
        }
        let pts_us = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_micros() as i64)
            .unwrap_or(0);
        (shared.sink)(Frame { key, pts_us, data, codec, width: shared.width, height: shared.height });
    }
}

unsafe fn is_keyframe(sample: SampleBuffer) -> bool {
    unsafe {
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, 0);
        if attachments.is_null() || CFArrayGetCount(attachments) == 0 {
            return true;
        }
        let dict = CFArrayGetValueAtIndex(attachments, 0);
        let not_sync = CFDictionaryGetValue(dict, kCMSampleAttachmentKey_NotSync);
        not_sync.is_null() || CFBooleanGetValue(not_sync) == 0
    }
}
