' Portable hidden launcher; the adjacent PowerShell wrapper stays read-only unless apply is explicit.
Set files = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
wrapper = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "sync-providers-auto.ps1")
command = "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -File " & QuoteArg(wrapper)
For Each argument In WScript.Arguments
    command = command & " " & QuoteArg(argument)
Next
result = shell.Run(command, 0, True)
WScript.Quit result

Function QuoteArg(value)
    quoted = Chr(34)
    slashes = 0
    For index = 1 To Len(value)
        character = Mid(value, index, 1)
        If character = "\" Then
            slashes = slashes + 1
        Else
            If character = Chr(34) Then
                quoted = quoted & String(2 * slashes + 1, "\") & Chr(34)
            Else
                quoted = quoted & String(slashes, "\") & character
            End If
            slashes = 0
        End If
    Next
    QuoteArg = quoted & String(2 * slashes, "\") & Chr(34)
End Function
