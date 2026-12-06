package toast

import (
	"context"
	"fmt"
	"strings"
	"time"
)

const DefaultAppID = "com.studynext.desktop"

type Reminder struct {
	TaskID        string
	TaskTitle     string
	CourseName    string
	DueAt         time.Time
	OffsetMinutes int
}

type Notifier interface {
	Notify(context.Context, Reminder) error
}

// DiscardNotifier simulates successful delivery in a committed dry run.
type DiscardNotifier struct{}

func (DiscardNotifier) Notify(context.Context, Reminder) error { return nil }

type WindowsToastNotifier struct {
	AppID    string
	IconPath string
}

func (n WindowsToastNotifier) xml(reminder Reminder) string {
	title := "学习提醒 · " + formatOffset(reminder.OffsetMinutes)
	course := ""
	if reminder.CourseName != "" {
		course = "【" + reminder.CourseName + "】"
	}
	body := fmt.Sprintf("%s《%s》将于 %s 截止", course, reminder.TaskTitle, reminder.DueAt.Local().Format("01/02 15:04"))
	return buildXML(title, body, reminder.TaskID, n.IconPath)
}

func formatOffset(minutes int) string {
	switch {
	case minutes%1440 == 0:
		return fmt.Sprintf("提前 %d 天", minutes/1440)
	case minutes%60 == 0:
		return fmt.Sprintf("提前 %d 小时", minutes/60)
	default:
		return fmt.Sprintf("提前 %d 分钟", minutes)
	}
}

var escapeXML = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&apos;")

func buildXML(title, body, taskID, iconPath string) string {
	image := ""
	if iconPath != "" {
		image = `<image placement="appLogoOverride" src="` + escapeXML.Replace(iconPath) + `"/>`
	}
	return `<toast activationType="protocol" launch="` + escapeXML.Replace("studynext://task/"+encodeURIComponent(taskID)) + `">` +
		`<visual><binding template="ToastGeneric"><text>` + escapeXML.Replace(title) + `</text><text>` +
		escapeXML.Replace(body) + `</text>` + image + `</binding></visual><audio silent="true"/></toast>`
}

func encodeURIComponent(value string) string {
	const hex = "0123456789ABCDEF"
	var encoded strings.Builder
	for i := 0; i < len(value); i++ {
		b := value[i]
		if b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z' || b >= '0' && b <= '9' || strings.ContainsRune("-_.!~*'()", rune(b)) {
			encoded.WriteByte(b)
		} else {
			encoded.WriteByte('%')
			encoded.WriteByte(hex[b>>4])
			encoded.WriteByte(hex[b&15])
		}
	}
	return encoded.String()
}
