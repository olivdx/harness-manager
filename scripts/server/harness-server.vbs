' Launched by the HarnessServer Scheduled Task: wscript.exe harness-server.vbs <node> <bundle> <log>
' Runs the server in a hidden window and waits for it. Exit code 0 (graceful shutdown) ends this script
' with 0. Any other exit code is logged and the server is started again after 60 s: Task Scheduler's own
' restart-on-failure does not restart a program that started and then exited with an error.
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

Function Pad(n)
  Pad = Right("0" & n, 2)
End Function

Sub LogLine(text)
  Dim t, f
  t = Now
  On Error Resume Next
  Set f = fso.OpenTextFile(args(2), 8, True)
  f.WriteLine Year(t) & "-" & Pad(Month(t)) & "-" & Pad(Day(t)) & " " & Pad(Hour(t)) & ":" & Pad(Minute(t)) & ":" & Pad(Second(t)) & " " & text
  f.Close
  On Error GoTo 0
End Sub

Do
  code = sh.Run(cmd, 0, True)
  If code = 0 Then Exit Do
  LogLine "harness-server.vbs: server exited with code " & code & "; restarting in 60 s"
  WScript.Sleep 60000
Loop
WScript.Quit 0
