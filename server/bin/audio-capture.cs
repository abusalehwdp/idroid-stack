using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace AudioCapture {
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorComObject {}

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator {
        int NotImpl1();
        [PreserveSig]
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice {
        [PreserveSig]
        int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient {
        [PreserveSig]
        int Initialize(int ShareMode, int StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr AudioSessionGuid);
        int GetBufferSize(out uint pNumBufferFrames);
        int GetStreamLatency(out long phnsLatency);
        int GetCurrentPadding(out uint pNumPaddingFrames);
        int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
        [PreserveSig]
        int GetMixFormat(out IntPtr ppDeviceFormat);
        int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        [PreserveSig]
        int Start();
        [PreserveSig]
        int Stop();
        int Reset();
        int SetEventHandle(IntPtr eventHandle);
        [PreserveSig]
        int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient {
        [PreserveSig]
        int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
        [PreserveSig]
        int ReleaseBuffer(uint NumFramesRead);
        [PreserveSig]
        int GetNextPacketSize(out uint pNumFramesInNextPacket);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct WAVEFORMATEX {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    class Program {
        static int Main(string[] args) {
            try {
                var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
                IMMDevice device;
                int hr = enumerator.GetDefaultAudioEndpoint(0, 1, out device); // eRender=0, eMultimedia=1
                if (hr != 0 || device == null) {
                    Console.Error.WriteLine("NO_AUDIO_ENDPOINT:" + hr);
                    return 1;
                }

                Guid iidAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
                object obj;
                hr = device.Activate(ref iidAudioClient, 23, IntPtr.Zero, out obj);
                if (hr != 0) {
                    Console.Error.WriteLine("ACTIVATE_FAIL:" + hr);
                    return 1;
                }
                var audioClient = (IAudioClient)obj;

                IntPtr pFormat;
                hr = audioClient.GetMixFormat(out pFormat);
                if (hr != 0) {
                    Console.Error.WriteLine("MIX_FORMAT_FAIL:" + hr);
                    return 1;
                }

                var wf = (WAVEFORMATEX)Marshal.PtrToStructure(pFormat, typeof(WAVEFORMATEX));
                int channels = wf.nChannels;
                int sampleRate = (int)wf.nSamplesPerSec;
                int bits = wf.wBitsPerSample;
                int blockAlign = wf.nBlockAlign;

                // Output metadata header to stderr so Node knows exact format
                Console.Error.WriteLine(string.Format("AUDIO_FMT:{0}:{1}:{2}", sampleRate, channels, bits));
                Console.Error.Flush();

                // AUDCLNT_SHAREMODE_SHARED = 0, AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000
                hr = audioClient.Initialize(0, 0x00020000, 400000, 0, pFormat, IntPtr.Zero); // 40ms buffer
                Marshal.FreeCoTaskMem(pFormat);
                if (hr != 0) {
                    Console.Error.WriteLine("INIT_FAIL:" + hr);
                    return 1;
                }

                Guid iidCapture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
                object capObj;
                hr = audioClient.GetService(ref iidCapture, out capObj);
                if (hr != 0) {
                    Console.Error.WriteLine("GET_SERVICE_FAIL:" + hr);
                    return 1;
                }
                var capture = (IAudioCaptureClient)capObj;

                hr = audioClient.Start();
                if (hr != 0) {
                    Console.Error.WriteLine("START_FAIL:" + hr);
                    return 1;
                }

                var stdout = Console.OpenStandardOutput();
                byte[] rawBuf = new byte[65536];
                // Convert 32-bit float stereo/multi-channel to compact 16-bit PCM mono/stereo (Int16)
                // Always output 16-bit stereo (or mono if 1ch) for low bandwidth & universal Web Audio decoding
                int outCh = channels >= 2 ? 2 : 1;
                byte[] pcm16Buf = new byte[65536];

                while (true) {
                    uint packetLen = 0;
                    capture.GetNextPacketSize(out packetLen);
                    if (packetLen == 0) {
                        Thread.Sleep(10);
                        continue;
                    }

                    while (packetLen > 0) {
                        IntPtr dataPtr;
                        uint numFrames;
                        uint flags;
                        ulong devPos, qpcPos;
                        hr = capture.GetBuffer(out dataPtr, out numFrames, out flags, out devPos, out qpcPos);
                        if (hr != 0) break;

                        int byteCount = (int)(numFrames * blockAlign);
                        if (byteCount > 0) {
                            bool isSilent = (flags & 2) != 0; // AUDCLNT_BUFFERFLAGS_SILENT
                            if (!isSilent && bits == 32) {
                                if (rawBuf.Length < byteCount) rawBuf = new byte[byteCount];
                                Marshal.Copy(dataPtr, rawBuf, 0, byteCount);

                                int outBytes = (int)numFrames * outCh * 2;
                                if (pcm16Buf.Length < outBytes) pcm16Buf = new byte[outBytes];

                                int outIdx = 0;
                                bool hasNonZero = false;
                                for (int f = 0; f < numFrames; f++) {
                                    int frameBase = f * blockAlign;
                                    for (int c = 0; c < outCh; c++) {
                                        float sample = BitConverter.ToSingle(rawBuf, frameBase + c * 4);
                                        if (sample > 1.0f) sample = 1.0f;
                                        else if (sample < -1.0f) sample = -1.0f;
                                        short s16 = (short)(sample * 32767.0f);
                                        if (s16 != 0) hasNonZero = true;
                                        pcm16Buf[outIdx++] = (byte)(s16 & 0xFF);
                                        pcm16Buf[outIdx++] = (byte)((s16 >> 8) & 0xFF);
                                    }
                                }
                                // Skip sending pure silence to save bandwidth!
                                if (hasNonZero) {
                                    stdout.Write(pcm16Buf, 0, outBytes);
                                    stdout.Flush();
                                }
                            }
                        }

                        capture.ReleaseBuffer(numFrames);
                        capture.GetNextPacketSize(out packetLen);
                    }
                }
            } catch (Exception ex) {
                Console.Error.WriteLine("ERR:" + ex.Message);
                return 1;
            }
        }
    }
}
