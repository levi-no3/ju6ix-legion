@echo off
setlocal
set CSC=C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe
set FW=C:\Windows\Microsoft.NET\Framework64\v4.0.30319
set ROOT=%~dp0..
"%CSC%" /nologo /target:winexe /platform:anycpu /win32icon:"%ROOT%\web\ju6ix-legion-round.ico" /out:"%~dp0Ju6ix Legion 1.0.exe" /reference:"%FW%\System.dll" /reference:"%FW%\System.Core.dll" /reference:"%FW%\System.Drawing.dll" /reference:"%FW%\System.Windows.Forms.dll" /reference:"%~dp0Microsoft.Web.WebView2.Core.dll" /reference:"%~dp0Microsoft.Web.WebView2.WinForms.dll" "%~dp0HarnessApp.cs"


