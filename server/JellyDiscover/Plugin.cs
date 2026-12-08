using Jellyfin.Plugin.JellyDiscover.Configuration;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;

namespace Jellyfin.Plugin.JellyDiscover;

public sealed class Plugin : BasePlugin<PluginConfiguration>, IHasWebPages
{
    public Plugin(IApplicationPaths applicationPaths, IXmlSerializer xmlSerializer)
        : base(applicationPaths, xmlSerializer)
    {
        Instance = this;
    }

    public static Plugin? Instance { get; private set; }

    public override string Name => "JellyDiscover";
    public override string Description => "Search your media library by title, genre, tag, actor or director.";

    public override Guid Id => new("8e50e629-69b9-4cd0-9917-6716e0d78ca5");

    public override void UpdateConfiguration(BasePluginConfiguration configuration)
    {
        if (configuration is not PluginConfiguration settings || !PluginConfiguration.IsValid(settings.VisibleFilters)
            || settings.MatchMode is not ("OR" or "AND")
            || !PluginConfiguration.IsSupportedFilter(settings.DefaultSelection))
        {
            throw new ArgumentException("Filters must be unique supported names in display order.", nameof(configuration));
        }

        base.UpdateConfiguration(configuration);
    }

    public IEnumerable<PluginPageInfo> GetPages() =>
    [
        new PluginPageInfo
        {
            Name = "JellyDiscover",
            DisplayName = "JellyDiscover",
            EmbeddedResourcePath = "Jellyfin.Plugin.JellyDiscover.Configuration.configPage.html",
            EnableInMainMenu = true,
            MenuSection = "plugins",
            MenuIcon = "search"
        }
    ];
}
