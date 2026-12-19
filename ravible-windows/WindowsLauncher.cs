using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class WindowsLauncher
{
#if RAVIBLE_LOCAL
    private const string Site = "http://localhost:3002";
    private const string Profile = "LocalEdgeProfile";
#else
    private const string Site = "https://calixam.ir";
    private const string Profile = "EdgeProfile";
#endif

    [STAThread]
    private static void Main()
    {
        string[] roots = {
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
        };
        foreach (string root in roots)
        {
            string edge = Path.Combine(root, @"Microsoft\Edge\Application\msedge.exe");
            if (!File.Exists(edge)) continue;

            try
            {
                string profile = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Ravible", Profile);
                Process.Start(new ProcessStartInfo {
                    FileName = edge,
                    Arguments = "--app=" + Site + " --user-data-dir=\"" + profile + "\"",
                    UseShellExecute = false
                });
                return;
            }
            catch (Exception error)
            {
                MessageBox.Show(error.Message, "Ravible", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
        }
        MessageBox.Show("Microsoft Edge is required to open Ravible.", "Ravible",
            MessageBoxButtons.OK, MessageBoxIcon.Error);
    }
}
