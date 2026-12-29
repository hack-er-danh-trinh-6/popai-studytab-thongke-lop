package com.health.pop.ui.navigation

sealed class Screen(val route: String, val title: String) {
    object Auth : Screen("auth", "Xác thực")
    object Home : Screen("home", "Hôm nay")
    object Prevention : Screen("prevention", "Tự đánh giá")
    object Assessment : Screen("assessment/{phase}", "Phiếu khảo sát")
    object AssessmentResult : Screen("assessment_result", "Kết quả đánh giá")
    object Plan : Screen("plan", "Kế hoạch")
    object Focus : Screen("focus", "Tập trung")
    object Journal : Screen("journal", "Nhật ký")
    object Progress : Screen("progress", "Tiến bộ")
    object AI : Screen("ai", "POP-AI")
    object Study : Screen("study", "Học tập")
    object HomeworkAI : Screen("homework_ai", "AI Giáo sư bài tập")
    object Classroom : Screen("classroom", "Lớp học")
    object Tracker : Screen("tracker", "Theo dõi app")
    object PhoneOtp : Screen("phone_otp", "Xác thực số điện thoại")
}
