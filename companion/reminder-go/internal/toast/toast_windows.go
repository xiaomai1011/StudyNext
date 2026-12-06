package toast

import (
	"context"
	"fmt"
	"strings"
	"time"

	"studynext-reminder/internal/powershell"
)

func (n WindowsToastNotifier) Notify(ctx context.Context, reminder Reminder) error {
	appID := n.AppID
	if appID == "" {
		appID = DefaultAppID
	}
	script := strings.Join([]string{
		"$null=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]",
		"$null=[Windows.UI.Notifications.ToastNotification,Windows.UI.Notifications,ContentType=WindowsRuntime]",
		"$null=[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]",
		"$xml=New-Object Windows.Data.Xml.Dom.XmlDocument",
		"$xml.LoadXml(" + powershell.Quote(n.xml(reminder)) + ")",
		"$toast=[Windows.UI.Notifications.ToastNotification]::new($xml)",
		"$notifier=[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(" + powershell.Quote(appID) + ")",
		"if($notifier.Setting -ne 'Enabled'){throw ('Windows notifications: ' + $notifier.Setting)}",
		"$notifier.Show($toast)",
	}, "\n")
	if _, err := powershell.Run(ctx, 10*time.Second, script); err != nil {
		return fmt.Errorf("show Windows reminder toast: %w", err)
	}
	return nil
}
