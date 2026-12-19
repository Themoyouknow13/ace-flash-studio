"""Persistent 1 Hz Windows GPU + System RAM telemetry worker (NVIDIA CUDA + AMD ROCm).

Zero external dependencies:
- Probes nvidia-smi when an NVIDIA GPU is present for exact VRAM/util/temp/power/clock/fan.
- Otherwise probes Windows Registry + PDH dedicated VRAM/engine counters + optional AMD ADL2.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import json
import shutil
import subprocess
import sys
import time
import winreg


def probe_nvidia_smi() -> dict[str, object] | None:
    exe = shutil.which("nvidia-smi")
    if not exe:
        return None
    try:
        res = subprocess.run(
            [
                exe,
                "--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw,clocks.current.graphics,fan.speed",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=2.0,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if res.returncode != 0 or not res.stdout.strip():
            return None
        line = res.stdout.strip().splitlines()[0]
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 5:
            return None

        def _num(idx: int) -> float | None:
            if idx >= len(parts):
                return None
            val = parts[idx]
            if not val or val in ("[N/A]", "N/A", "[Not Supported]"):
                return None
            try:
                return float(val)
            except ValueError:
                return None

        mem_used_mb = _num(1) or 0.0
        mem_total_mb = _num(2) or 0.0
        util = _num(3) or 0.0
        temp = _num(4)
        power = _num(5)
        clock = _num(6)
        fan = _num(7)
        return {
            "gpuName": parts[0] or "NVIDIA GPU",
            "arch": "cuda",
            "backend": "cuda",
            "vramUsedBytes": int(mem_used_mb * 1024 * 1024),
            "vramTotalBytes": int(mem_total_mb * 1024 * 1024),
            "gpuUtilPct": round(min(100.0, max(0.0, util)), 1),
            "computeUtilPct": round(min(100.0, max(0.0, util)), 1),
            "tempC": round(temp, 1) if temp is not None else None,
            "powerW": round(power, 1) if power is not None else None,
            "clockMhz": int(clock) if clock is not None else None,
            "fanRpm": int(fan) if fan is not None else None,
        }
    except Exception:
        return None


def read_registry_gpu_info() -> tuple[str, int, str]:
    fallback_name = "Local GPU"
    best_name = fallback_name
    vram_total = 0
    best_backend = "unknown"
    base_key = r"SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, base_key) as root:
            idx = 0
            while True:
                try:
                    sub = winreg.EnumKey(root, idx)
                    idx += 1
                except OSError:
                    break
                if not sub.isdigit():
                    continue
                try:
                    with winreg.OpenKey(root, sub) as k:
                        desc, _ = winreg.QueryValueEx(k, "DriverDesc")
                        desc_str = str(desc)
                        mem = 0
                        try:
                            qw, _ = winreg.QueryValueEx(k, "HardwareInformation.qwMemorySize")
                            if isinstance(qw, int):
                                mem = qw
                            elif isinstance(qw, bytes) and len(qw) >= 8:
                                mem = int.from_bytes(qw[:8], "little")
                        except OSError:
                            pass
                        low = desc_str.lower()
                        is_amd = "amd" in low or "radeon" in low
                        is_nv = "nvidia" in low or "geforce" in low or "rtx" in low
                        if is_nv and mem >= vram_total:
                            best_name = desc_str
                            vram_total = mem
                            best_backend = "cuda"
                        elif is_amd and (best_backend != "cuda" or mem > vram_total):
                            best_name = desc_str
                            vram_total = mem
                            best_backend = "rocm"
                        elif best_name == fallback_name and mem > vram_total:
                            best_name = desc_str
                            vram_total = mem
                except OSError:
                    continue
    except OSError:
        pass
    return best_name, vram_total, best_backend


class MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [
        ("dwLength", wintypes.DWORD),
        ("dwMemoryLoad", wintypes.DWORD),
        ("ullTotalPhys", ctypes.c_uint64),
        ("ullAvailPhys", ctypes.c_uint64),
        ("ullTotalPageFile", ctypes.c_uint64),
        ("ullAvailPageFile", ctypes.c_uint64),
        ("ullTotalVirtual", ctypes.c_uint64),
        ("ullAvailVirtual", ctypes.c_uint64),
        ("sullAvailExtendedVirtual", ctypes.c_uint64),
    ]


kernel32 = ctypes.windll.kernel32


def read_ram() -> tuple[int, int]:
    ms = MEMORYSTATUSEX()
    ms.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
    if kernel32.GlobalMemoryStatusEx(ctypes.byref(ms)):
        return int(ms.ullTotalPhys - ms.ullAvailPhys), int(ms.ullTotalPhys)
    return 0, 0


pdh = ctypes.windll.pdh
PDH_FMT_DOUBLE = 0x00000200
PDH_MORE_DATA = 0x800007D2

pdh.PdhOpenQueryW.argtypes = [wintypes.LPCWSTR, ctypes.c_void_p, ctypes.POINTER(wintypes.HANDLE)]
pdh.PdhOpenQueryW.restype = wintypes.LONG
pdh.PdhAddEnglishCounterW.argtypes = [wintypes.HANDLE, wintypes.LPCWSTR, ctypes.c_void_p, ctypes.POINTER(wintypes.HANDLE)]
pdh.PdhAddEnglishCounterW.restype = wintypes.LONG
pdh.PdhCollectQueryData.argtypes = [wintypes.HANDLE]
pdh.PdhCollectQueryData.restype = wintypes.LONG
pdh.PdhGetFormattedCounterArrayW.argtypes = [
    wintypes.HANDLE,
    wintypes.DWORD,
    ctypes.POINTER(wintypes.DWORD),
    ctypes.POINTER(wintypes.DWORD),
    ctypes.c_void_p,
]
pdh.PdhGetFormattedCounterArrayW.restype = wintypes.DWORD
pdh.PdhCloseQuery.argtypes = [wintypes.HANDLE]
pdh.PdhCloseQuery.restype = wintypes.LONG


class PDH_FMT_COUNTERVALUE_DOUBLE(ctypes.Structure):
    _fields_ = [("CStatus", wintypes.DWORD), ("doubleValue", ctypes.c_double)]


class PDH_FMT_COUNTERVALUE_ITEM_W(ctypes.Structure):
    _fields_ = [("szName", wintypes.LPWSTR), ("FmtValue", PDH_FMT_COUNTERVALUE_DOUBLE)]


def read_counter_array(counter: wintypes.HANDLE) -> list[tuple[str, float]]:
    buf_size = wintypes.DWORD(0)
    item_count = wintypes.DWORD(0)
    res = pdh.PdhGetFormattedCounterArrayW(
        counter, PDH_FMT_DOUBLE, ctypes.byref(buf_size), ctypes.byref(item_count), None
    )
    if res != PDH_MORE_DATA or buf_size.value == 0:
        return []
    buf = ctypes.create_string_buffer(buf_size.value)
    res = pdh.PdhGetFormattedCounterArrayW(
        counter, PDH_FMT_DOUBLE, ctypes.byref(buf_size), ctypes.byref(item_count), buf
    )
    if res != 0:
        return []
    arr = ctypes.cast(buf, ctypes.POINTER(PDH_FMT_COUNTERVALUE_ITEM_W))
    out: list[tuple[str, float]] = []
    for i in range(item_count.value):
        item = arr[i]
        if item.FmtValue.CStatus == 0 and item.szName:
            out.append((item.szName, float(item.FmtValue.doubleValue)))
    return out


class AdlProbe:
    def __init__(self) -> None:
        self.ok = False
        self.ctx = ctypes.c_void_p(0)
        self.adapter_idx = -1
        self.dll = None
        self._alloc_cb = None
        try:
            self.dll = ctypes.CDLL(r"C:\Windows\System32\atiadlxx.dll")
            ALLOC_CB = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_int)
            self._kept_bufs: list[ctypes.Array[ctypes.c_char]] = []

            def _malloc(size: int) -> int:
                b = ctypes.create_string_buffer(size)
                self._kept_bufs.append(b)
                if len(self._kept_bufs) > 128:
                    self._kept_bufs.pop(0)
                return ctypes.addressof(b)

            self._alloc_cb = ALLOC_CB(_malloc)
            self.dll.ADL2_Main_Control_Create.argtypes = [ALLOC_CB, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p)]
            self.dll.ADL2_Main_Control_Create.restype = ctypes.c_int
            if self.dll.ADL2_Main_Control_Create(self._alloc_cb, 1, ctypes.byref(self.ctx)) != 0:
                return

            num_adapters = ctypes.c_int(0)
            self.dll.ADL2_Adapter_NumberOfAdapters_Get.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int)]
            self.dll.ADL2_Adapter_NumberOfAdapters_Get.restype = ctypes.c_int
            if self.dll.ADL2_Adapter_NumberOfAdapters_Get(self.ctx, ctypes.byref(num_adapters)) != 0 or num_adapters.value <= 0:
                return

            class AdapterInfo(ctypes.Structure):
                _fields_ = [
                    ("iSize", ctypes.c_int),
                    ("iAdapterIndex", ctypes.c_int),
                    ("strUDID", ctypes.c_char * 256),
                    ("iBusNumber", ctypes.c_int),
                    ("iDeviceNumber", ctypes.c_int),
                    ("iFunctionNumber", ctypes.c_int),
                    ("iVendorID", ctypes.c_int),
                    ("strAdapterName", ctypes.c_char * 256),
                    ("strDisplayName", ctypes.c_char * 256),
                    ("iPresent", ctypes.c_int),
                    ("iExist", ctypes.c_int),
                    ("strDriverPath", ctypes.c_char * 256),
                    ("strDriverPathExt", ctypes.c_char * 256),
                    ("strPNPString", ctypes.c_char * 256),
                    ("iOSDisplayIndex", ctypes.c_int),
                ]

            infos = (AdapterInfo * num_adapters.value)()
            for i in range(num_adapters.value):
                infos[i].iSize = ctypes.sizeof(AdapterInfo)
            self.dll.ADL2_Adapter_AdapterInfo_Get.argtypes = [
                ctypes.c_void_p,
                ctypes.POINTER(AdapterInfo),
                ctypes.c_int,
            ]
            self.dll.ADL2_Adapter_AdapterInfo_Get.restype = ctypes.c_int
            if self.dll.ADL2_Adapter_AdapterInfo_Get(self.ctx, infos, ctypes.sizeof(infos)) == 0:
                for i in range(num_adapters.value):
                    if infos[i].iVendorID == 0x1002 and infos[i].iExist:
                        self.adapter_idx = infos[i].iAdapterIndex
                        break
            if self.adapter_idx >= 0:
                self.ok = hasattr(self.dll, "ADL2_OverdriveN_Temperature_Get") or hasattr(
                    self.dll, "ADL2_New_QueryPMLogData_Get"
                )
        except Exception:
            self.ok = False

    def sample(self) -> dict[str, float | int | None]:
        out: dict[str, float | int | None] = {"tempC": None, "powerW": None, "clockMhz": None, "fanRpm": None}
        if not self.ok or self.dll is None or self.adapter_idx < 0:
            return out
        try:
            if hasattr(self.dll, "ADL2_OverdriveN_Temperature_Get"):
                temp = ctypes.c_int(0)
                self.dll.ADL2_OverdriveN_Temperature_Get.argtypes = [
                    ctypes.c_void_p,
                    ctypes.c_int,
                    ctypes.c_int,
                    ctypes.POINTER(ctypes.c_int),
                ]
                self.dll.ADL2_OverdriveN_Temperature_Get.restype = ctypes.c_int
                if self.dll.ADL2_OverdriveN_Temperature_Get(self.ctx, self.adapter_idx, 1, ctypes.byref(temp)) == 0:
                    if 1000 <= temp.value <= 130000:
                        out["tempC"] = round(temp.value / 1000.0, 1)
                    elif 1 <= temp.value <= 130:
                        out["tempC"] = float(temp.value)
        except Exception:
            pass

        try:
            if hasattr(self.dll, "ADL2_New_QueryPMLogData_Get"):
                class SingleSensorData(ctypes.Structure):
                    _fields_ = [("supported", ctypes.c_int), ("value", ctypes.c_int)]

                class PMLogDataOutput(ctypes.Structure):
                    _fields_ = [("size", ctypes.c_int), ("sensors", SingleSensorData * 256)]

                data = PMLogDataOutput()
                data.size = ctypes.sizeof(PMLogDataOutput)
                self.dll.ADL2_New_QueryPMLogData_Get.argtypes = [
                    ctypes.c_void_p,
                    ctypes.c_int,
                    ctypes.POINTER(PMLogDataOutput),
                ]
                self.dll.ADL2_New_QueryPMLogData_Get.restype = ctypes.c_int
                if self.dll.ADL2_New_QueryPMLogData_Get(self.ctx, self.adapter_idx, ctypes.byref(data)) == 0:
                    if data.sensors[1].supported and data.sensors[1].value > 0:
                        out["clockMhz"] = int(data.sensors[1].value)
                    if out["tempC"] is None and data.sensors[8].supported and data.sensors[8].value > 0:
                        out["tempC"] = float(data.sensors[8].value)
                    if data.sensors[13].supported and data.sensors[13].value >= 0:
                        out["fanRpm"] = int(data.sensors[13].value)
                    if data.sensors[29].supported and data.sensors[29].value >= 0:
                        out["powerW"] = float(data.sensors[29].value)
        except Exception:
            pass
        return out

    def close(self) -> None:
        try:
            if self.dll and self.ctx.value:
                self.dll.ADL2_Main_Control_Destroy(self.ctx)
        except Exception:
            pass


def main() -> None:
    first_nv = probe_nvidia_smi()
    use_nvidia = first_nv is not None

    gpu_name, vram_total, reg_backend = read_registry_gpu_info()
    adl = None if use_nvidia else AdlProbe()

    query = wintypes.HANDLE(0)
    c_vram = wintypes.HANDLE(0)
    c_eng = wintypes.HANDLE(0)
    pdh_ok = False
    if not use_nvidia and pdh.PdhOpenQueryW(None, None, ctypes.byref(query)) == 0:
        r1 = pdh.PdhAddEnglishCounterW(query, r"\GPU Adapter Memory(*)\Dedicated Usage", None, ctypes.byref(c_vram))
        r2 = pdh.PdhAddEnglishCounterW(query, r"\GPU Engine(*)\Utilization Percentage", None, ctypes.byref(c_eng))
        if r1 == 0 and r2 == 0:
            pdh.PdhCollectQueryData(query)
            pdh_ok = True

    try:
        while True:
            ram_used, ram_total = read_ram()
            if use_nvidia:
                nv = probe_nvidia_smi() or first_nv or {}
                payload = {
                    "ts": time.time(),
                    "ramUsedBytes": ram_used,
                    "ramTotalBytes": ram_total,
                    **nv,
                }
            else:
                vram_used = 0
                gpu_util = 0.0
                compute_util = 0.0
                if pdh_ok:
                    pdh.PdhCollectQueryData(query)
                    vrams = read_counter_array(c_vram)
                    if vrams:
                        vram_used = int(max(v for _, v in vrams))
                    engs = read_counter_array(c_eng)
                    util_3d = 0.0
                    util_comp = 0.0
                    for name, val in engs:
                        low = name.lower()
                        if "engtype_compute" in low:
                            util_comp += val
                        elif "engtype_3d" in low:
                            util_3d += val
                    compute_util = round(min(100.0, max(0.0, util_comp)), 1)
                    gpu_util = round(min(100.0, max(0.0, max(util_comp, util_3d))), 1)

                sensors = adl.sample() if adl else {"tempC": None, "powerW": None, "clockMhz": None, "fanRpm": None}
                arch = "gfx1201" if "9070" in gpu_name else reg_backend
                payload = {
                    "ts": time.time(),
                    "gpuName": gpu_name,
                    "arch": arch,
                    "backend": reg_backend,
                    "vramUsedBytes": vram_used,
                    "vramTotalBytes": vram_total,
                    "gpuUtilPct": gpu_util,
                    "computeUtilPct": compute_util,
                    "ramUsedBytes": ram_used,
                    "ramTotalBytes": ram_total,
                    **sensors,
                }
            sys.stdout.write(json.dumps(payload) + "\n")
            sys.stdout.flush()
            time.sleep(1.0)
    except KeyboardInterrupt:
        pass
    finally:
        if pdh_ok:
            pdh.PdhCloseQuery(query)
        if adl:
            adl.close()


if __name__ == "__main__":
    main()
