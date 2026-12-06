package toast

import (
	"strings"
	"testing"
	"time"
)

func TestReminderToastXML(t *testing.T) {
	got := buildXML(`学习 & "提醒"`, "《作业》 <截止>", "作业/10+%'!()*~", `file:///D:/icons/a'b&c.png`)
	want := `<toast activationType="protocol" launch="studynext://task/%E4%BD%9C%E4%B8%9A%2F10%2B%25&apos;!()*~">` +
		`<visual><binding template="ToastGeneric"><text>学习 &amp; &quot;提醒&quot;</text><text>《作业》 &lt;截止&gt;</text>` +
		`<image placement="appLogoOverride" src="file:///D:/icons/a&apos;b&amp;c.png"/></binding></visual><audio silent="true"/></toast>`
	if got != want {
		t.Errorf("toast XML = %s, want %s", got, want)
	}
}

func TestReminderToastLabels(t *testing.T) {
	for minutes, want := range map[int]string{4320: "提前 3 天", 1440: "提前 1 天", 180: "提前 3 小时", 60: "提前 1 小时", 90: "提前 90 分钟"} {
		if got := formatOffset(minutes); got != want {
			t.Errorf("offset %d = %q, want %q", minutes, got, want)
		}
	}
	got := (WindowsToastNotifier{}).xml(Reminder{
		TaskID: "id", TaskTitle: "作业", CourseName: "课程", OffsetMinutes: 60,
		DueAt: time.Date(2026, 11, 22, 9, 7, 0, 0, time.Local),
	})
	if !strings.Contains(got, `<text>学习提醒 · 提前 1 小时</text><text>【课程】《作业》将于 11/22 09:07 截止</text>`) || strings.Contains(got, "<image") {
		t.Errorf("unexpected toast text: %s", got)
	}
}
