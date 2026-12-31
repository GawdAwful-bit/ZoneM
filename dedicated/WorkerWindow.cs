using System;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class WorkerWindow
{
    private const string WorkerImage = "AnomalyDX11.exe";
    private const string WindowClass = "_XRAY_1.5";
    private const string WindowTitle = "S.T.A.L.K.E.R.: Anomaly";
    private const uint QueryAndSynchronize = 0x00101000; // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    private const uint WaitTimeout = 258;
    private const uint PollMilliseconds = 200;
    private const uint OwnerWindow = 4; // GW_OWNER
    private const int HideWindow = 0; // SW_HIDE

    private static int Main(string[] args)
    {
        uint workerId;
        string expectedImage;
        if (!ReadArguments(args, out workerId, out expectedImage))
            return 2;

        IntPtr self = GetCurrentProcess();
        uint parentId = GetParentId(self);
        if (parentId == 0 || parentId == workerId)
            return 3;

        IntPtr parent = OpenProcess(QueryAndSynchronize, false, parentId);
        if (parent == IntPtr.Zero)
            return 3;
        IntPtr worker = IntPtr.Zero;
        try
        {
            worker = OpenProcess(QueryAndSynchronize, false, workerId);
            if (worker == IntPtr.Zero || GetParentId(worker) != parentId ||
                !CreatedBefore(parent, self, worker) || !MatchesImage(worker, expectedImage))
                return 3;

            return Monitor(workerId, parent, worker);
        }
        finally
        {
            if (worker != IntPtr.Zero)
                CloseHandle(worker);
            CloseHandle(parent);
        }
    }

    private static bool ReadArguments(string[] args, out uint workerId, out string expectedImage)
    {
        workerId = 0;
        expectedImage = null;
        if (args.Length != 4)
            return false;

        for (int i = 0; i < args.Length; i += 2)
        {
            if (string.Equals(args[i], "-WorkerId", StringComparison.OrdinalIgnoreCase) && workerId == 0)
            {
                if (!uint.TryParse(args[i + 1], NumberStyles.None, CultureInfo.InvariantCulture, out workerId) || workerId == 0)
                    return false;
            }
            else if (string.Equals(args[i], "-WorkerExe", StringComparison.OrdinalIgnoreCase) && expectedImage == null)
            {
                expectedImage = args[i + 1].Replace('/', '\\');
            }
            else
            {
                return false;
            }
        }

        if (workerId == 0 || expectedImage == null ||
            !(expectedImage.StartsWith("\\\\", StringComparison.Ordinal) ||
              (expectedImage.Length >= 3 && expectedImage[1] == ':' && expectedImage[2] == '\\')))
            return false;

        try
        {
            expectedImage = Path.GetFullPath(expectedImage);
            return string.Equals(Path.GetFileName(expectedImage), WorkerImage, StringComparison.OrdinalIgnoreCase);
        }
        catch (ArgumentException) { return false; }
        catch (NotSupportedException) { return false; }
        catch (PathTooLongException) { return false; }
    }

    private static bool MatchesImage(IntPtr worker, string expectedImage)
    {
        var image = new StringBuilder(32768);
        int length = image.Capacity;
        return QueryFullProcessImageName(worker, 0, image, ref length) &&
            string.Equals(image.ToString(), expectedImage, StringComparison.OrdinalIgnoreCase);
    }

    private static uint GetParentId(IntPtr process)
    {
        ProcessBasicInformation info;
        int returnedLength;
        int status = NtQueryInformationProcess(process, 0, out info,
            Marshal.SizeOf(typeof(ProcessBasicInformation)), out returnedLength);
        return status == 0 ? unchecked((uint)info.ParentProcessId.ToInt64()) : 0;
    }

    private static bool CreatedBefore(IntPtr parent, IntPtr self, IntPtr worker)
    {
        long parentTime, selfTime, workerTime, exit, kernel, user;
        return GetProcessTimes(parent, out parentTime, out exit, out kernel, out user) &&
            GetProcessTimes(self, out selfTime, out exit, out kernel, out user) &&
            GetProcessTimes(worker, out workerTime, out exit, out kernel, out user) &&
            parentTime <= selfTime && parentTime <= workerTime;
    }

    private static int Monitor(uint workerId, IntPtr parent, IntPtr worker)
    {
        var processes = new[] { parent, worker };
        var className = new StringBuilder(256);
        var title = new StringBuilder(256);
        EnumWindowsCallback inspect = delegate(IntPtr window, IntPtr unused)
        {
            if (BelongsToWorker(window, workerId) && IsWindowVisible(window) &&
                GetWindow(window, OwnerWindow) == IntPtr.Zero &&
                GetClassName(window, className, className.Capacity) == WindowClass.Length &&
                string.Equals(className.ToString(), WindowClass, StringComparison.Ordinal) &&
                GetWindowText(window, title, title.Capacity) == WindowTitle.Length &&
                string.Equals(title.ToString(), WindowTitle, StringComparison.Ordinal) &&
                BelongsToWorker(window, workerId) &&
                WaitForMultipleObjects(2, processes, false, 0) == WaitTimeout)
            {
                ShowWindowAsync(window, HideWindow);
            }
            return true;
        };

        // Keep checking after the first hide. A graphics reset may show or recreate the window.
        uint state = WaitForMultipleObjects(2, processes, false, 0);
        while (state == WaitTimeout)
        {
            EnumWindows(inspect, IntPtr.Zero);
            state = WaitForMultipleObjects(2, processes, false, PollMilliseconds);
        }
        return state < 2 ? 0 : 4;
    }

    private static bool BelongsToWorker(IntPtr window, uint workerId)
    {
        uint owner;
        return GetWindowThreadProcessId(window, out owner) != 0 && owner == workerId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessBasicInformation
    {
        public IntPtr ExitStatus;
        public IntPtr PebAddress;
        public IntPtr AffinityMask;
        public IntPtr BasePriority;
        public IntPtr ProcessId;
        public IntPtr ParentProcessId;
    }

    private delegate bool EnumWindowsCallback(IntPtr window, IntPtr parameter);

    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(IntPtr process, int informationClass,
        out ProcessBasicInformation information, int informationLength, out int returnLength);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    private static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit,
        out long kernel, out long user);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder image, ref int length);
    [DllImport("kernel32.dll")]
    private static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool waitAll, uint milliseconds);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsCallback callback, IntPtr parameter);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder title, int capacity);
    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr window, int command);
}
