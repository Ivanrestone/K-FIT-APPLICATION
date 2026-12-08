// app/forgot-password.tsx
import { useSignIn } from "@clerk/expo/legacy";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useState } from "react";
import { useSoundEffects } from "@/components/shared/SoundEffectsProvider";
import { formatClerkError } from "@/lib/auth";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";

export default function ForgotPasswordScreen() {
  const playSound = useSoundEffects();
  const { isLoaded: isSignInLoaded, signIn, setActive } = useSignIn();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [step, setStep] = useState<"request" | "verify">("request");
  const [loading, setLoading] = useState(false);

  const handleRequestCode = async () => {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) {
      playSound("warning");
      Alert.alert("Error", "Please enter your email");
      return;
    }
    if (!isSignInLoaded || !signIn) {
      playSound("warning");
      Alert.alert("Error", "Authentication is still loading. Please try again.");
      return;
    }

    setLoading(true);
    try {
      await signIn.create({
        strategy: "reset_password_email_code",
        identifier: normalizedEmail,
      });
      playSound("success");
      setStep("verify");
      Alert.alert(
        "Code Sent",
        `We sent a password reset code to ${normalizedEmail}.`,
      );
    } catch (error) {
      playSound("warning");
      Alert.alert(
        "Error",
        formatClerkError(error, "Reset password failed"),
      );
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async () => {
    if (!code.trim()) {
      playSound("warning");
      Alert.alert("Error", "Please enter the reset code from your email");
      return;
    }
    if (!newPassword) {
      playSound("warning");
      Alert.alert("Error", "Please enter a new password");
      return;
    }
    if (!isSignInLoaded || !signIn) {
      playSound("warning");
      Alert.alert("Error", "Authentication is still loading. Please try again.");
      return;
    }

    setLoading(true);
    try {
      const result = await signIn.attemptFirstFactor({
        strategy: "reset_password_email_code",
        code: code.trim(),
        password: newPassword,
      });

      if (result.status === "complete" && result.createdSessionId) {
        await setActive({ session: result.createdSessionId });
        playSound("success");
        Alert.alert("Success", "Your password has been reset.");
        router.replace("/login");
      } else {
        playSound("warning");
        Alert.alert(
          "Verification Incomplete",
          "Could not complete password reset. Please check your code.",
        );
      }
    } catch (error) {
      playSound("warning");
      Alert.alert(
        "Error",
        formatClerkError(error, "Reset password failed"),
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <TouchableOpacity style={styles.backButton} onPress={() => router.back()}>
        <Ionicons name="arrow-back" size={24} color="#f0d995" />
      </TouchableOpacity>

      <View style={styles.content}>
        <View style={styles.iconCircle}>
          <Ionicons name="lock-closed-outline" size={40} color="#f0d995" />
        </View>

        <Text style={styles.title}>Reset Password</Text>
        <Text style={styles.subtitle}>
          {step === "request"
            ? "Enter your email and we'll send you a reset code to get back into your account."
            : "Enter the verification code sent to your email and choose a new password."}
        </Text>

        {step === "request" ? (
          <>
            <View style={styles.inputWrapper}>
              <TextInput
                style={styles.input}
                placeholder="Email Address"
                placeholderTextColor="#8a8a8f"
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                keyboardType="email-address"
              />
            </View>

            <TouchableOpacity
              style={[styles.button, loading && styles.disabledButton]}
              onPress={handleRequestCode}
              disabled={loading}
            >
              <Text style={styles.buttonText}>
                {loading ? "SENDING..." : "SEND RESET CODE"}
              </Text>
            </TouchableOpacity>
          </>
        ) : (
          <>
            <View style={styles.inputWrapper}>
              <TextInput
                style={styles.input}
                placeholder="6-digit Reset Code"
                placeholderTextColor="#8a8a8f"
                value={code}
                onChangeText={setCode}
                keyboardType="number-pad"
              />
            </View>

            <View style={styles.inputWrapper}>
              <TextInput
                style={styles.input}
                placeholder="New Password"
                placeholderTextColor="#8a8a8f"
                value={newPassword}
                onChangeText={setNewPassword}
                secureTextEntry
                autoCapitalize="none"
              />
            </View>

            <TouchableOpacity
              style={[styles.button, loading && styles.disabledButton]}
              onPress={handleResetPassword}
              disabled={loading}
            >
              <Text style={styles.buttonText}>
                {loading ? "RESETTING..." : "RESET PASSWORD"}
              </Text>
            </TouchableOpacity>
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const GOLD_BORDER = "#c8aa68";

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#000000",
    padding: 24,
    justifyContent: "center",
  },
  backButton: {
    position: "absolute",
    top: 60,
    left: 24,
    zIndex: 10,
    padding: 8,
  },
  content: {
    width: "100%",
    maxWidth: 400,
    alignSelf: "center",
    alignItems: "center",
  },
  iconCircle: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: "rgba(240, 217, 149, 0.1)",
    borderWidth: 1,
    borderColor: "rgba(240, 217, 149, 0.3)",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 24,
  },
  title: {
    color: "#e1c991",
    fontSize: 28,
    fontWeight: "600",
    marginBottom: 12,
  },
  subtitle: {
    color: "#8a8a8f",
    fontSize: 14,
    textAlign: "center",
    lineHeight: 22,
    marginBottom: 32,
  },
  inputWrapper: {
    width: "100%",
    borderWidth: 1,
    borderColor: GOLD_BORDER,
    borderRadius: 8,
    backgroundColor: "rgba(38, 40, 39, 0.85)",
    marginBottom: 24,
  },
  input: {
    paddingHorizontal: 16,
    paddingVertical: 16,
    color: "#f0d995",
    fontSize: 15,
  },
  button: {
    width: "100%",
    backgroundColor: "#b9842d",
    borderWidth: 1,
    borderColor: "#e6c879",
    borderRadius: 13,
    paddingVertical: 16,
    alignItems: "center",
  },
  disabledButton: {
    backgroundColor: "#6b5626",
  },
  buttonText: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "700",
    letterSpacing: 1.2,
  },
});
