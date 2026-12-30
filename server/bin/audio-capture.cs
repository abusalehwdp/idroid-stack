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
                int hr = enumerator.GetDefaultAudioEndpoint(0, 1, out device);
                if (hr != 0 || device == null) {
                    Console.Error.WriteLine("NO_AUDIO_ENDPOINT:" + hr);
                    return 1;
                }

                Guid iidAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
                object obj;
                hr = device.Activate(ref iidAudioClient, 23, IntPtr.Zero, out obj);
                if (hr != 0) return 1;
                var audioClient = (IAudioClient)obj;

                IntPtr pFormat;
                hr = audioClient.GetMixFormat(out pFormat);
                if (hr != 0) return 1;

                var wf = (WAVEFORMATEX)Marshal.PtrToStructure(pFormat, typeof(WAVEFORMATEX));
                int channels = wf.nChannels;
                int sampleRate = (int)wf.nSamplesPerSec;
                int bits = wf.wBitsPerSample;
                int blockAlign = wf.nBlockAlign;

                // Output compact Mono 16-bit PCM (half bandwidth, zero stutter on mobile!)
                Console.Error.WriteLine(string.Format("AUDIO_FMT:{0}:1:16", sampleRate));
                Console.Error.Flush();

                hr = audioClient.Initialize(0, 0x00020000, 600000, 0, pFormat, IntPtr.Zero); // 60ms buffer
                Marshal.FreeCoTaskMem(pFormat);
                if (hr != 0) return 1;

                Guid iidCapture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
                object capObj;
                hr = audioClient.GetService(ref iidCapture, out capObj);
                if (hr != 0) return 1;
                var capture = (IAudioCaptureClient)capObj;

                hr = audioClient.Start();
                if (hr != 0) return 1;

                var stdout = Console.OpenStandardOutput();
                byte[] rawBuf = new byte[65536];
                byte[] monoBuf = new byte[65536];

                while (true) {
                    uint packetLen = 0;
                    capture.GetNextPacketSize(out packetLen);
                    if (packetLen == 0) {
                        Thread.Sleep(8);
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
                        if (byteCount > 0 && bits == 32) {
                            bool isSilent = (flags & 2) != 0;
                            if (!isSilent) {
                                if (rawBuf.Length < byteCount) rawBuf = new byte[byteCount];
                                Marshal.Copy(dataPtr, rawBuf, 0, byteCount);

                                int outBytes = (int)numFrames * 2;
                                if (monoBuf.Length < outBytes) monoBuf = new byte[outBytes];

                                int outIdx = 0;
                                bool hasAudio = false;
                                for (int f = 0; f < numFrames; f++) {
                                    int frameBase = f * blockAlign;
                                    float sample = BitConverter.ToSingle(rawBuf, frameBase);
                                    if (channels >= 2) {
                                        sample = 0.5f * (sample + BitConverter.ToSingle(rawBuf, frameBase + 4));
                                    }
                                    if (sample > 1.0f) sample = 1.0f;
                                    else if (sample < -1.0f) sample = -1.0f;
                                    short s16 = (short)(sample * 32767.0f);
                                    if (s16 > 2 || s16 < -2) hasAudio = true;
                                    monoBuf[outIdx++] = (byte)(s16 & 0xFF);
                                    monoBuf[outIdx++] = (byte)((s16 >> 8) & 0xFF);
                                }

                                if (hasAudio) {
                                    stdout.Write(monoBuf, 0, outBytes);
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
