using System.Windows;

namespace ZoneM;

public partial class PackReviewWindow : Window
{
    public PackReviewWindow(PackReview pack)
    {
        InitializeComponent();
        static string Size(long n) => n < 1048576 ? $"{n:N0} bytes" : $"{n / 1048576.0:N2} MiB";
        Summary.Text = $"Download {Size(pack.Missing)}   ·   {Size(pack.Bytes)} total   ·   {pack.Files} files   ·   {pack.Scripts} scripts";
        Details.Text = $"Server   {pack.Server}\nSource   {pack.Source.Host}";
        SourceUrl.Text = pack.Source.AbsoluteUri;
        ContentsList.Text = string.Join("\n", pack.Packages);
        Fingerprint.Text = pack.Digest;
    }

    void Accept(object sender, RoutedEventArgs e) => DialogResult = true;
}
