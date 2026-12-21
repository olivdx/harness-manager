' Launched by the HarnessServer Scheduled Task: wscript.exe harness-server.vbs <node> <bundle> <log>
' Runs the server in a hidden window, waits for it, and hands its exit code back to the task.
Option Explicit
Dim args, cmd, sh, fso, code
Set args = WScript.Arguments
If args.Count < 3 Then WScript.Quit 2
Set fso = CreateObject("Scripting.FileSystemObject")
On Error Resume Next
If Not fso.FolderExists(fso.GetParentFolderName(args(2))) Then fso.CreateFolder fso.GetParentFolderName(args(2))
On Error GoTo 0
cmd = """" & args(0) & """ """ & args(1) & """ --log """ & args(2) & """"
Set sh = CreateObject("WScript.Shell")
code = sh.Run(cmd, 0, True)
WScript.Quit code
